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
  const snap = await db.collection("clients").get();
  const match = snap.docs.find((d) => {
    const data = d.data();
    return normalizePhone(data.phone) === normalized && data.pin === pin;
  });
  if (!match) {
    throw new HttpsError("not-found", "No match found.");
  }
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
  const data = doc.data();
  const candidate = hashPin(pin, data.salt);
  if (candidate !== data.hash) {
    throw new HttpsError("permission-denied", "Incorrect PIN.");
  }
  const token = await auth.createCustomToken(ADMIN_UID, { admin: true });
  return { token };
});

/**
 * The salon's walk-up check-in kiosk. There is deliberately no credential
 * here: anyone who opens the check-in screen gets one of these tokens, the
 * same way anyone standing at the iPad can already tap a name.
 *
 * What keeps this safe is the *claim*, not the login. A kiosk token carries
 * {kiosk: true} and nothing else, and firestore.rules grants that claim only
 * the four things punching a loyalty card needs: read the client list, read
 * visit records, create a visit record, and bump the check-in counter in
 * settings/config. It cannot delete anything, cannot touch services, slots,
 * trends, licences or the rest of settings, cannot read secure/*, and cannot
 * edit a client. Everything on the admin side still requires the admin PIN.
 */
exports.kioskLogin = onCall(async () => {
  const token = await auth.createCustomToken(KIOSK_UID, { kiosk: true });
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
