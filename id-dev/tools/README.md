# Audit tooling (not deployed)

Rendered-contrast audits of Petali ID in a real browser (Chromium via Playwright, Python). They measure the colour of every text element and the colour actually painted behind it (a screenshot with all text hidden), and report WCAG contrast under 4.5:1 (3:1 for large text).

- `audit-server.ts`: boots the real backend (needs `TEST_DATABASE_URL`), seeds one account with two computers and synchronised data, serves the real `id/` files on the same origin.
  `cd cloud && TEST_DATABASE_URL=postgres://... npx tsx ../id-dev/tools/audit-server.ts 8099`
- `dark-audit.py http://127.0.0.1:8099 OUTDIR [day] [night]`: web Petali ID, desktop and mobile widths, sign-in, register, all signed-in screens, hover and focus states.
- `desktop-dark-audit.py APP_DIR OUTDIR`: the desktop app's Petali ID panel (Account, Computers, Family) in the real renderer with a stubbed `petaliAPI`; the day/night theme is resolved by the app's own schedule with a pinned clock, and live theme switching is measured too.

Results at the end of Phase 1: web 0 failures (day/night, desktop/mobile); desktop panel 0 failures (day/night, after live switches). Before: web day 27/14, night 1/1; desktop panel night 107, day 6.
