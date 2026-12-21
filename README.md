# Lift Log

Phone-first workout log for one person. It is a static site you can add to the iPhone home screen. The real program is stored only as `site/program.enc.json`. Logs stay on the phone.

Expected site: [https://hijjennings.github.io/lift-log/](https://hijjennings.github.io/lift-log/)

## Use it

Open the personal link (`https://hijjennings.github.io/lift-log/#k=…`) in Safari. The fragment is the decryption key. It is not sent to the server. Lift Log downloads the encrypted program, unlocks it on the phone, and opens the next workout.

To keep it on the Home Screen: from that Safari page, tap Share, then Add to Home Screen, then open the icon once while online. The icon’s start URL carries the same fragment, so the Home Screen app (which does not share Safari’s storage) can unlock the program into its own storage. After that, the app opens straight to the next workout, including offline.

Workouts follow program order. Rest days are optional. Log any day whenever you do it, and edit the performed date if you need to back-date a session. There is no missed-day state. Last time matches the same program workout (Push 1 stays with Push 1). Weight and reps accept text such as `BW` or `135+chains`. A reps line of `Double Drop Set` or `Triple Drop Set` adds those extra rows on that set. `Rest Pause`, or a line ending in `RP`, adds an After pause box. A line like `6x4 Cluster` becomes six rows. Estimated 1RM uses the best single cluster row and ignores drop rows and pause reps.

Logs that already live in Brave do not move themselves onto a Home Screen icon. In Brave, reload the tab once after this update, open Settings → Backup & transfer, and tap Copy backup. Then open the home-screen icon, which starts on Backup & transfer when it has no logs, and tap Paste backup. If paste is blocked, long-press the box and paste. Download backup still saves a JSON file, and Restore backup merges that file in. Imports never replace existing logs.

When `site/sync.enc.json` is present, finishing a workout day also copies the log to a Secret GitHub Gist. The backup file is AES-256-GCM ciphertext unlocked by the same personal link (`#k=`). If iOS later clears storage, opening the Home Screen icon restores the sessions with no extra taps. Settings → Backup & transfer still has Copy, Paste, Download, and Restore, plus Cloud Backup status, Back up now, and Restore from cloud. A private GitHub repo remains available as a second backend.

Settings has export (CSV and a JSON backup), restore, and units. Settings → Advanced can still load a program file. That picker is not on the first screen.

CSV columns: `date, week, day, workout, exercise, set, weight, reps, completed_day`.

## Privacy

Do not commit a real `program.json`, excerpts, or screenshots that show real exercise names. `uploads/` and `program.json` are gitignored. `site/program.enc.json` is AES-256-GCM ciphertext (`{v, alg, iv, ct}`, no AAD). The only plaintext program in the repo is `tests/fixtures/sample-program.json`, and every exercise in it is named Sample Exercise.

Do not commit `program.key`, a plaintext sync config, a GitHub token, or a real `site/sync.enc.json`. Encrypt the sync config on a computer:

```bash
node scripts/encrypt-sync-config.mjs --key-file program.key --in sync.json --out site/sync.enc.json
```

The default `sync.json` is a Secret Gist:

```json
{
  "provider": "github-gist",
  "gistId": "…",
  "filename": "lift-log-backup.enc.json",
  "token": "…",
  "encryptBackup": true
}
```

Use a classic GitHub token with only the `gist` scope. `encryptBackup` defaults to `true`, so the gist holds ciphertext even though a secret gist is unlisted. A private repo config is `{ "provider": "github-repo", "owner", "repo", "path", "branch", "token", "encryptBackup" }`; that backend stores readable JSON unless `encryptBackup` is `true`. The phone never asks for the token. If `sync.enc.json` is missing, Lift Log stays local-only.

## program.json

The app accepts the exported program shape, including extra fields:

- `days[]` with `week`, `day` (1 = Monday … 7 = Sunday), `titlePrinted`, `focus`, `page`, `isRest`, `restText`, `pageNote`, `footerNote`, optional `flag` (a short warning string), and `exercises`.
- Rest days (`isRest: true`) show `restText` and can be checked off. **Up next** skips them. Leaving them unchecked changes nothing.
- `exercises[].reps` is an array of strings. One entry applies to every set. Otherwise each set uses its own line when that line exists.
- Notes may say warm-up, `Can Substitute W/ …`, drop set, or superset. The app shows those and keeps warm-ups out of PRs.
- `schedule[]` rows that have no matching day (Week 13 Day 6 and Day 7 in the full program) open with the deload text.
- `deload` and `glossary` have their own screens.

## Develop

```bash
npm install
npx playwright install webkit
npm test
npm start
```

`npm start` serves `site/` at http://127.0.0.1:4173 .

To check a private program file locally without printing its text:

```bash
PROGRAM_JSON=/path/to/program.json npm run check:real
PROGRAM_JSON=/path/to/program.json npx playwright test tests/real-program.spec.js
```

## GitHub Pages

The workflow `.github/workflows/pages.yml` publishes the `site/` directory on every push to `main`. Merging to `main` publishes the site. Do not merge a branch until you mean to ship it.

The repository owner has to turn Pages on once (this cannot be done from the workflow file):

1. Open this repository on GitHub.
2. **Settings → Pages**.
3. Under **Build and deployment**, set **Source** to **GitHub Actions**.
4. Merge the workflow to `main` (or run it with **Actions → Deploy GitHub Pages → Run workflow**).

The first run may ask you to approve the `github-pages` environment. After it succeeds, the site is at https://hijjennings.github.io/lift-log/ .
