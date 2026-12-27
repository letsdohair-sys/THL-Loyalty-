const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { getAuth } = require("firebase-admin/auth");
const crypto = require("crypto");

initializeApp();
const db = getFirestore();
const auth = getAuth();

const ADMIN_UID = "admin";
const KIOSK_UID = "kiosk";
const ADMIN_DOC = db.collection("secure").doc("admin");

function normalizePhone(phone) {
  return (phone || "").replace(/\D/g, "").slice(-9);
}

function hashPin(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 64).toString("hex");
}

/**
 * Counts failed sign-ins so a PIN cannot be guessed by trying them all.
 * The attempt is counted before the PIN is checked, in a transaction, so
 * many guesses sent at once cannot slip past. Success gives it back.
 */
async function takeAttempt(key, max, minutes) {
  const id = crypto.createHash("sha256").update(key).digest("hex").slice(0, 40);
  const ref = db.collection("loginAttempts").doc(id);
  await db.runTransaction(async (tx) => {
    const snap = await tx.get(ref);
    const now = Date.now();
    const d = snap.exists && snap.data().until > now ? snap.data() : { count: 0, until: now + minutes * 60000 };
    if (d.count >= max) {
      throw new HttpsError("resource-exhausted", "Too many tries. Please wait a few minutes and try again.");
    }
    tx.set(ref, { count: d.count + 1, until: d.until });
  });
  return () => ref.set({ count: FieldValue.increment(-1) }, { merge: true });
}

const ipOf = (request) => (request.rawRequest && request.rawRequest.ip) || "unknown";

async function verifyAdminPin(request, pin) {
  if (!pin || String(pin).length < 4) {
    throw new HttpsError("invalid-argument", "PIN must be at least 4 digits.");
  }
  const undoIp = await takeAttempt("admin-ip:" + ipOf(request), 5, 15);
  const undoAll = await takeAttempt("admin-all", 40, 60);
  const doc = await ADMIN_DOC.get();
  if (!doc.exists) throw new HttpsError("failed-precondition", "not-configured");
  const data = doc.data();
  const a = Buffer.from(hashPin(pin, data.salt), "hex");
  const b = Buffer.from(data.hash, "hex");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    throw new HttpsError("permission-denied", "Incorrect PIN.");
  }
  await undoIp();
  await undoAll();
}

function newSalt() {
  return crypto.randomBytes(16).toString("hex");
}

/**
 * Verifies a client's phone + PIN against Firestore (via the Admin SDK,
 * which bypasses security rules) and mints a custom auth token whose uid
 * equals the client's Firestore document ID. Firestore rules then check
 * request.auth.uid == clientId, so the client can only ever read/write
 * their own data once signed in with this token.
 */
exports.clientLogin = onCall(async (request) => {
  const phone = request.data && request.data.phone;
  const pin = request.data && request.data.pin;
  if (!phone || !pin) {
    throw new HttpsError("invalid-argument", "Phone and PIN are required.");
  }
  const normalized = normalizePhone(phone);
  const undoPhone = await takeAttempt("client:" + normalized, 5, 15);
  const undoIp = await takeAttempt("client-ip:" + ipOf(request), 20, 15);
  const snap = await db.collection("clients").get();
  const match = snap.docs.find((d) => {
    const data = d.data();
    return normalizePhone(data.phone) === normalized && data.pin === pin;
  });
  if (!match) {
    throw new HttpsError("not-found", "No match found.");
  }
  await undoPhone();
  await undoIp();
  const token = await auth.createCustomToken(match.id);
  return { token, client: { id: match.id, ...match.data() } };
});

/**
 * Verifies (or, on first run, sets up) the admin PIN. The PIN itself is
 * stored hashed+salted in secure/admin, a document Firestore rules lock
 * out entirely for client SDKs (allow read, write: if false) - only this
 * function, running with Admin SDK privileges, ever touches it. On
 * success mints a custom token carrying the {admin: true} claim, which
 * Firestore rules check via request.auth.token.admin.
 */
exports.adminLogin = onCall(async (request) => {
  const pin = request.data && request.data.pin;
  const setup = !!(request.data && request.data.setup);
  if (!pin || String(pin).length < 4) {
    throw new HttpsError("invalid-argument", "PIN must be at least 4 digits.");
  }
  const doc = await ADMIN_DOC.get();
  if (!doc.exists) {
    if (!setup) {
      throw new HttpsError("failed-precondition", "not-configured");
    }
    const salt = newSalt();
    await ADMIN_DOC.set({
      hash: hashPin(pin, salt),
      salt,
      createdAt: new Date().toISOString(),
    });
    const token = await auth.createCustomToken(ADMIN_UID, { admin: true });
    return { token };
  }
  await verifyAdminPin(request, pin);
  const token = await auth.createCustomToken(ADMIN_UID, { admin: true });
  return { token };
});

/**
 * Unlocks check-in on one device. It needs the admin PIN (or an admin who is
 * already signed in), once per device; the device then stays unlocked. The
 * claim is deliberately a new one: sessions handed out by the old, open
 * version of this function carry {kiosk: true}, which the rules now ignore.
 */
exports.kioskLogin = onCall(async (request) => {
  const isAdmin = !!(request.auth && request.auth.token && request.auth.token.admin === true);
  if (!isAdmin) await verifyAdminPin(request, request.data && request.data.pin);
  const token = await auth.createCustomToken(KIOSK_UID, { kioskDevice: true });
  return { token };
});

/**
 * Public, non-secret status check so the client app can show "set up
 * your admin PIN" vs "admin sign in" without ever reading the secret.
 */
exports.adminStatus = onCall(async () => {
  const doc = await ADMIN_DOC.get();
  return { configured: doc.exists };
});

/**
 * One-time migration: moves the admin PIN out of settings/config (a
 * document that becomes readable by any signed-in client under the new
 * rules) into the locked-down secure/admin doc, hashed+salted, then
 * deletes the plaintext field from settings/config. Safe to call
 * unauthenticated because it is fully idempotent and self-disabling: it
 * only ever acts once (guarded by secure/admin not already existing),
 * and it only relocates a value that was already world-readable under
 * the *old* rules this deploy replaces - it creates no new exposure.
 */
exports.migrateAdminPin = onCall(async () => {
  const secureDoc = await ADMIN_DOC.get();
  if (secureDoc.exists) {
    return { migrated: false, reason: "already-migrated" };
  }
  const settingsRef = db.collection("settings").doc("config");
  const settingsDoc = await settingsRef.get();
  const existingPin = settingsDoc.exists ? settingsDoc.data().adminPin : null;
  if (!existingPin) {
    return { migrated: false, reason: "no-existing-pin" };
  }
  const salt = newSalt();
  await ADMIN_DOC.set({
    hash: hashPin(existingPin, salt),
    salt,
    createdAt: new Date().toISOString(),
    migratedFromSettings: true,
  });
  await settingsRef.update({ adminPin: FieldValue.delete() });
  return { migrated: true };
});

// ---------------------------------------------------------------------------
// Website visitor stats (thehairloungebynickita.net)
//
// The public site is static (GitHub Pages), so it cannot count its own
// traffic. These two endpoints do it instead. Writes go through the Admin
// SDK, so the siteStats collection stays completely closed to client SDKs -
// nobody can reach in from a browser and inflate or scramble the numbers.
// ---------------------------------------------------------------------------

const { onRequest } = require("firebase-functions/v2/https");

const SITE_ORIGINS = [
  "https://www.thehairloungebynickita.net",
  "https://thehairloungebynickita.net",
];

// Page paths become Firestore map keys, so they must not contain dots or
// slashes. "/services.html" -> "services", "/" -> "home".
function pageKey(raw) {
  let p = String(raw || "").split("?")[0].split("#")[0];
  p = p.replace(/^\/+/, "").replace(/\.html?$/i, "");
  p = p.toLowerCase().replace(/[^a-z0-9-]/g, "-").replace(/-+/g, "-");
  p = p.replace(/^-|-$/g, "");
  return p ? p.slice(0, 40) : "home";
}

function todayKey() {
  // Fixed to Eastern time so "today" means today in Smyrna, not UTC.
  return new Date().toLocaleDateString("en-CA", { timeZone: "America/New_York" });
}

// Booking happens off-site, so a click on a booking link is the last thing
// we can see. Only these two are accepted, so a stray request cannot invent
// new counters.
const BOOKING_KINDS = ["hair", "head_spa"];

// Where a visitor arrived from, recorded once per visitor per day. Fixed
// list, so a stray request cannot invent new counters.
const SOURCES = ["instagram", "facebook", "google", "direct", "other"];

exports.recordVisit = onRequest(
  { cors: SITE_ORIGINS, region: "us-central1" },
  async (req, res) => {
    try {
      const day = todayKey();

      // c=hair | head_spa records a booking click instead of a page view.
      // It must not touch views or visitors: the visitor is already counted
      // for the page they clicked from, and counting it again would
      // overstate both.
      const kind = String(req.query.c || "");
      if (BOOKING_KINDS.indexOf(kind) !== -1) {
        await db.collection("siteStats").doc(day).set({
          date: day,
          updatedAt: FieldValue.serverTimestamp(),
          clicks: { [kind]: FieldValue.increment(1) },
        }, { merge: true });
        res.set("Cache-Control", "no-store");
        return res.status(204).send("");
      }

      // s=<source> records where a visitor came from. Like a booking click
      // it is not a page view, so views and visitors are left alone.
      const src = String(req.query.s || "");
      if (SOURCES.indexOf(src) !== -1) {
        await db.collection("siteStats").doc(day).set({
          date: day,
          updatedAt: FieldValue.serverTimestamp(),
          sources: { [src]: FieldValue.increment(1) },
        }, { merge: true });
        res.set("Cache-Control", "no-store");
        return res.status(204).send("");
      }

      const key = pageKey(req.query.p);
      // The browser sets u=1 only on the first page it opens that day, so
      // "visitors" counts people and "views" counts page loads.
      const isNewVisitor = req.query.u === "1";

      // Note: a dotted key like "pages.home" only works with update(), not
      // with set({merge:true}) - it would be stored as a literal field name.
      // A nested map merges correctly and the increment still applies.
      const update = {
        date: day,
        views: FieldValue.increment(1),
        updatedAt: FieldValue.serverTimestamp(),
        pages: { [key]: FieldValue.increment(1) },
      };
      if (isNewVisitor) update.visitors = FieldValue.increment(1);

      await db.collection("siteStats").doc(day).set(update, { merge: true });
      res.set("Cache-Control", "no-store");
      res.status(204).send("");
    } catch (e) {
      // Never let a counting failure surface to a visitor.
      console.error("recordVisit failed", e);
      res.status(204).send("");
    }
  }
);

exports.siteStats = onRequest(
  { cors: SITE_ORIGINS, region: "us-central1" },
  async (req, res) => {
    try {
      const snap = await db
        .collection("siteStats")
        .orderBy("date", "desc")
        .limit(120)
        .get();

      const days = snap.docs.map((d) => {
        const v = d.data() || {};
        return {
          date: d.id,
          views: v.views || 0,
          visitors: v.visitors || 0,
          pages: v.pages || {},
          clicks: v.clicks || {},
          sources: v.sources || {},
        };
      });

      res.set("Cache-Control", "no-store");
      res.status(200).json({ days });
    } catch (e) {
      console.error("siteStats failed", e);
      res.status(500).json({ error: "unavailable" });
    }
  }
);
