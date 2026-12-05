# A4CHAND V2 — SMM Panel (clone of the A4CHAND panel, same-to-same)

This is a **100% clone** of the A4CHAND Jaan ji SMM Panel, rebranded as
**A4CHAND V2** with its own horror DP/logo (green glowing skull, A4CHAND).
Every function is identical: Dashboard, Bot Safety, Panels, Orders, History,
Slot Generator, Chat, Chat V2, Channels, Editors & Updates, New Slots,
Approved Slots, Draft Orders, Help Center, A4CHAND Auto Editors, Auto Editor
Storage, Google Drive Connect (per-user multi-Drive backup), login + admin panel.

The original app is untouched — this clone has its own GitHub repo, its own
Neon Postgres database, its own Railway service/URL, and its own APK.
It starts EMPTY: no user data was copied from the original.

## What is inside

- `index.html`, `assets/`, `manifest.json`, `icon-*.png`, `dp.jpg`, `sw.js`
  — the built website (frontend), rebranded A4CHAND V2.
- `api-server/` — the API server (`index.mjs` + pino workers).
- `server.mjs` — serves this website and proxies `/api` to the API server.
- `run.sh` — starts everything on one port.

## What you need (the app is full-stack, not a static page)

Login, dashboard, orders and panels need the API server **and** a
PostgreSQL database. A website link alone cannot do login without them.

1. **Node.js 24+** and **PostgreSQL 16** installed.
2. Create a database, e.g.:
   ```
   CREATE USER whopx WITH PASSWORD 'choose-a-password';
   CREATE DATABASE whopx OWNER whopx;
   ```
3. Push the database tables (one time):
   ```
   DATABASE_URL=<your-new-Neon-or-local-URL> pnpm --filter @workspace/db run push
   ```
   (12 tables are created: users, panels, campaigns, history, order_slots, etc.)
4. Run:
   ```
   DATABASE_URL=<your-new-URL>
   SESSION_SECRET=<a-new-random-secret>
   ./run.sh
   ```
   Then open http://localhost:5000 in any browser — PC or mobile.

## Notes

- New users start as `approved: false` and need an admin to approve them —
  that is how the app was built.
- The admin account is created automatically by the server on first start
  from the email/password already hard-coded in the original source
  (a credential is hard-coded in source — change it in the source if you
  want a different admin login; it is not written here).
- `SESSION_SECRET` must be set to your own random value when hosting.
- For a public link, host this folder + a Postgres database, set the same
  two environment variables (`DATABASE_URL`, `SESSION_SECRET`), and run
  `node server.mjs`. The APK needs the same hosted backend URL to log in.
