# PB Studio: Prarthana Bhavan reel & video studio

Phone-first reel editor for the youth team: sermon shorts, fellowship and event reels, church quiz,
fun reels and announcements. Several videos and photos per reel, built-in and team-library music,
crop to 9:16, Gemini captions (Kannada + Hindi),
church branding and ending card, MP4 export, accounts (name + PIN), work zone with progress,
and an admin dashboard where finished videos can be watched and downloaded.

## What runs where
- `index.html` + `vendor/`: the app (runs on each phone; videos are edited on the phone).
- `functions/api/[[path]].js`: small server on Cloudflare Pages Functions.
- `church-key.js`: the built-in church Gemini key.
- `music/`: 5 original background tracks made for PB Studio (free to use).
- `sfx/`: 9 original sound effects for the quiz and fun kits.
- `logos/`: the built-in logo bank (navy seal, teal, purple cross, sunrise Bible, gold wordmark, classic red).
- Cloudflare D1 database `DB`: accounts, clips, progress.
- Cloudflare KV namespace `FILES`: finished videos (auto-deleted after 60 days).

## Setup (one time, about 15 minutes, all free, no card needed)
1. Cloudflare dashboard > Storage & Databases > D1 > Create database > name it `pbclips-db`.
2. Storage & Databases > KV > Create namespace > name it `pbclips-files`.
3. GitHub: create a new repo `pb-clips` and upload everything in this folder (keep the `functions` folder).
4. Cloudflare > Workers & Pages > Create > Pages > Connect to Git > pick `pb-clips`.
   Framework preset: None. Build command: (leave empty). Build output directory: `/`. Deploy.
5. The new Pages project > Settings > Bindings > Add:
   - D1 database: Variable name `DB`, database `pbclips-db`
   - KV namespace: Variable name `FILES`, namespace `pbclips-files`
   Then Deployments > latest > Retry deployment (bindings start working on a new deploy).
6. Custom domains > add `clips.prarthanabhavan.com` (remove it from the old upload-only project first).
7. Open https://clips.prarthanabhavan.com and create the ADMIN account first (the very first
   account becomes admin). Then the youth tap "New account" with their name and a 4 to 6 digit PIN.

Drag-and-drop upload in the dashboard does NOT run the `functions` folder, so use GitHub.

## Updating later
Change files in the GitHub repo; Cloudflare redeploys automatically in about a minute.

## Free limits (plenty for a church team)
- D1: 5 GB, 100,000 writes a day.
- KV: 1 GB stored (about 30 to 60 finished reels at a time), 1,000 writes a day
  (each finished reel uses 1 to 4). Videos delete themselves after 60 days; download the ones
  you want to keep, or delete them from the admin dashboard.
