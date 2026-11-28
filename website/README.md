# The Hair Lounge by Nickita — Website

Marketing website for the salon, kept separate from the loyalty app in this same repo.
Plain HTML/CSS/JS, no build step — open `index.html` directly or serve the folder statically.

## Structure

- `index.html` — home page
- `services.html` — services and pricing
- `gallery.html` — photo gallery
- `about.html` — about the studio
- `contact.html` — contact info and form
- `css/style.css` — shared styles
- `js/main.js` — mobile nav toggle, footer year, contact form handling
- `assets/` — put real photos here (logo, hero images, gallery shots)

## Still needed before this can go live

Everything marked `[ ... ]` on the pages is a real gap, not decoration:

- **Photos.** 14 slots — the hero, four on the home page, one on About, eight
  in the gallery. These are the biggest visual gap.
- **Prices.** The service list is real (pulled from the loyalty app) but every
  price reads `[ price ]`. Nickita keeps the real ones in the loyalty app
  under Services.
- **Street address, phone, and opening hours.** Currently placeholders in the
  footer of every page and on `contact.html`. The city (Smyrna, GA) is real.
- **The email** clients should write to.
- **The contact form** only shows a fake confirmation. It needs a real
  endpoint (Formspree, Netlify Forms, or similar) before anyone relies on it.
- **The map** on `contact.html` is a placeholder for a Google Maps embed.

## Already wired to real things

- The logo is the salon's own mark, lifted from the loyalty app.
- **Book Now / Book an Appointment** → the Salon Lofts scheduler.
- **Loyalty Rewards / Open Loyalty App** → the live loyalty app.
- The service menu matches the loyalty app's catalogue, so the two cannot
  drift apart.

## Deploying

Any static host works (GitHub Pages, Netlify, Vercel). For GitHub Pages from this repo,
set the Pages source to this `website/` folder (or a subdirectory deploy action), since
`index.html` at the repo root belongs to the loyalty app.
