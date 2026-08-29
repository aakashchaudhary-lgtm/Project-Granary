# Bin Floor Census — Vercel + Supabase or Google Sheets

Store staff walk the floor, **scan every bin QR**, and type in any bin whose label is missing
or in a non-standard format. Every capture is checked against the Shipsy master and flagged
**IN SYSTEM** or **NOT IN SYSTEM** on the spot.

The point is to find the bins Shipsy has never heard of. Validating an existing list can only
tell you whether that list is right; only a census tells you what is actually out there.

**Zero npm dependencies.** JWT signing uses Node's built-in `crypto`, Supabase and Sheets are
called over REST with `fetch`, QR decoding uses the browser's native `BarcodeDetector`.
Nothing to audit, nothing to patch, fast cold starts.

---

## Setup — about 20 minutes

### Supabase backend

Use this path when you want Vercel to write captures into Supabase instead of a Google Sheet.

1. Create a Supabase project.
2. Open **SQL Editor** and run [`supabase/schema.sql`](supabase/schema.sql).
3. Add these variables in **Vercel → Project → Settings → Environment Variables**:

| Variable | Where it comes from |
|---|---|
| `SUPABASE_URL` | Supabase project settings → API → Project URL |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase project settings → API → service_role key |
| `APP_SECRET` | generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |
| `STORAGE_BACKEND` | optional; set to `supabase`, or leave blank to auto-use Supabase when configured |

`SUPABASE_SERVICE_ROLE_KEY` is server-only. It must live in Vercel env vars, never in browser
code. When both Supabase vars are present, `/api/scan` writes to Supabase. If they are absent,
the app falls back to Google Sheets.

### Google Sheets backend

#### 1. Create the Google Sheet

New blank sheet. Copy its ID from the URL:

```
https://docs.google.com/spreadsheets/d/1AbC...XyZ/edit
                                      └──── this ────┘
```

Don't add tabs or headers — `npm run setup` builds them.

#### 2. Create a service account

You almost certainly do **not** need admin rights for this. Check first:
open <https://console.cloud.google.com/projectcreate>. If you can create a project, you're fine.
If it's greyed out with an org-policy message, jump to [If GCP is blocked](#if-gcp-is-blocked).

1. **Create a project** — name it `bin-census`.
2. **Enable the API** — APIs & Services → Library → search "Google Sheets API" → **Enable**.
3. **Create the account** — APIs & Services → Credentials → Create Credentials →
   *Service account*. Name `bin-census`. Skip the optional role and access steps — it needs
   no project IAM role at all, only sheet-level access.
4. **Make a key** — open the new service account → *Keys* → Add Key → Create new key →
   **JSON**. A file downloads. It contains a private key: treat it like a password, and never
   commit it.
5. **Share the sheet with it** — copy `client_email` from that JSON
   (`bin-census@....iam.gserviceaccount.com`), then in your Google Sheet click **Share** and
   add that address as **Editor**.

> Step 5 is the one people miss. Without it every call fails with
> `403 The caller does not have permission`, even though the credentials are valid.

#### 3. Configure locally

```bash
cp .env.example .env
```

| Variable | Where it comes from |
|---|---|
| `SHEET_ID` | the sheet URL |
| `GOOGLE_CLIENT_EMAIL` | `client_email` in the JSON key |
| `GOOGLE_PRIVATE_KEY` | `private_key` in the JSON — copy it **verbatim**, including `\n`, wrapped in double quotes |
| `APP_SECRET` | generate: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"` |

#### 4. Build the tabs

```bash
npm run setup
```

Creates **Scans**, **Sessions**, **Reference**, writes headers, lists all 40 stores with their
master sizes, and adds conditional formatting that highlights every captured bin missing from
Shipsy. Safe to re-run; it never touches captured data.

### Deploy

```bash
npm i -g vercel
vercel            # first run links the project
vercel --prod
```

Then add either the Supabase variables above or the four Google Sheets variables in
**Vercel → Project → Settings → Environment Variables** (Production + Preview) and redeploy.
For `GOOGLE_PRIVATE_KEY`, paste the value *without* the surrounding quotes — Vercel's UI stores
it literally.

### Share the link

```
https://YOUR-APP.vercel.app/                 store picks itself
https://YOUR-APP.vercel.app/?store=TL6T      pre-selected
```

**There is no passcode.** Anyone who opens the URL can pick any store and submit for it, so
the link itself is the only access control — keep it to store WhatsApp groups and internal
mail. See [Security](#security).

---

## How it works

```
public/index.html    →  the whole app + the 40 store codes, embedded
public/master/*.json →  full Shipsy master, ONE FILE PER STORE, lazy-loaded
public/stores.json   →  same store list as a reference file (not used by the page)
api/auth.js          →  opens a session; token bound to that one store
api/scan.js          →  writes captured bins to Supabase or Sheets
lib/                 →  supabase.js/google.js (REST) · auth.js (HMAC) · master.js · stores.js · http.js
data/master/*.json   →  the full 376,256-pair Shipsy master (server side)
supabase/schema.sql  →  tables for Supabase storage
```

### On the floor

Point the camera at a bin QR. It decodes, checks that store's master, and answers immediately:

- **NOT IN SYSTEM** (amber, high beep) — a physical bin Shipsy has never heard of. This is the
  find you are paying for.
- **IN SYSTEM** (green) — expected.
- **ALREADY CAPTURED** (grey, double buzz) — the same bin twice. Silently ignored, so walking a
  rack twice costs nothing.

Below the camera is a **type-in field** for bins with no QR label or a non-standard ID. Typed
entries are tagged `Typed`, so you can tell scanned truth from keyed truth.

The header keeps a running count: Captured / Not in system / In system / Typed. Torch toggle
for dark aisles. Everything is kept on the device, so a locked phone or a dead tab loses
nothing.

### Offline is a first-class path

The app **never blocks on the network.** If `/api/auth` cannot be reached — no signal in the
basement aisle, a dead Wi-Fi point by the loading bay, or simply not deployed yet — the walk
starts anyway in offline mode:

- a banner explains what is happening and how many bins are waiting
- capture, dedupe and the manual entry field all work normally
- everything is written to the phone as it happens
- each sync attempt first tries to mint a token; the moment signal returns it comes online by
  itself and uploads the backlog
- a token that expires mid-walk is dropped and re-minted rather than stranding the person
- if the walk finishes still offline, submitting explains the situation and offers a CSV
  instead of failing

The only hard stop is an unknown store code, which is a real error worth stopping for.

> **Previewing `public/index.html` on its own will show offline mode**, because there is no
> `/api` behind it. That is correct behaviour, not a bug. Run `npm run dev` or deploy to
> exercise the full path.

### What loads, and when

The **store list is embedded in the page** — 0.9 KB for all 40. The login screen therefore
works with the network completely down, which matters when the signal by the loading bay is
what it is. Regenerate it with `npm run build-stores` after any change to `data/master/`.

The **per-store master is fetched once at login** — median 90 KB, largest 447 KB (96 KB
gzipped). Embedding all 376,256 bins would be 3.7 MB, so this stays a fetch. If it fails the
page says so and capture continues; the IN/NOT IN SYSTEM badge just goes quiet, and the flags
are written correctly anyway because the server recomputes them.

**The flags written to storage are recomputed server-side.** A tampered client cannot mark an
invented bin as "in system"; `api/scan.js` looks it up from `data/master/` and overwrites
whatever the browser claimed. Tested.

### Storage layout

Supabase uses these tables:

| Table | Shape |
|---|---|
| `bin_census_scans` | one row per captured bin, keyed by `(session_id, seq)` |
| `bin_census_sessions` | one row per completed floor walk |

Google Sheets uses these tabs:

| Tab | Shape |
|---|---|
| **Scans** | one row per captured bin, 14 columns |
| **Sessions** | one row per completed floor walk |
| **Reference** | Shipsy master size per store, for comparison |

Rows where `In Shipsy Master = NO` are highlighted automatically in Google Sheets. In Supabase,
filter `bin_census_scans` where `in_shipsy_master = false`.

### Requirements

Chrome on Android, over HTTPS (Vercel gives you that). QR decoding uses the browser's native
`BarcodeDetector` — **iOS Safari does not implement it**. On an unsupported browser the page
says so plainly and the manual entry field keeps working, so nobody is stranded. You confirmed
Android-only, which is why there is no 200 KB decoder library in the bundle.

---

## Two things to know before you roll out

### Duplicate rows and retries

Scans upload incrementally: the phone pushes only what it has not pushed yet, in numbered
batches. If a write succeeds but the response is lost, the phone retries and those rows land
again. That is deliberate — **losing a scan is worse than retrying one.**

In Supabase, `(session_id, seq)` is the primary key and retries upsert into the same row. In
Google Sheets, duplicate rows are possible; dedupe on `(Session ID, Seq)`:

```
=QUERY(Scans!A:N, "select A, B, I, M group by A, B, I, M", 1)
```

### Quota

Supabase removes the Google Sheets write quota as the main bottleneck. Google Sheets allows
**60 writes/minute per user**, and the service account counts as a single
user. The app batches — one write per sync, carrying up to 500 scans — and syncs every 20
seconds or every 25 scans, whichever comes first. That leaves plenty of headroom for a handful
of stores at once, but if you schedule all 40 for the same morning, **stagger it**. Writes
retry with exponential backoff and the device keeps everything locally, so a throttled sync is
a delay, never data loss.

### Security

**Be clear-eyed: there is no authentication.** Anyone with the URL can open a session for any
store and submit as any name and employee ID. If that is not acceptable, the honest fix is
Google sign-in restricted to `gofynd.com`, not a shared code.

What the build still does:

- A session token is HMAC-signed, expires in 12 hours, and is **bound to one store**. A session
  opened for TL6T cannot write into TD0S's rows. This is data integrity, not identity.
- Every derived flag is recomputed server-side.
- Values starting with `=`, `+`, `-` or `@` are prefixed with an apostrophe, so a bin ID or
  name like `=HYPERLINK(...)` lands as text rather than a live formula.
- Storage secrets live only in Vercel env vars, never in the browser.

---

## A note on the master data

The Shipsy master holds **376,256 store-bin pairs, but only 375,506 distinct bins.** The other
750 are the same physical location written two ways — `207.3.1` vs `207-3-1`, and `ZZZ-1` /
`Zzz-1` / `zzz-1`. Every lookup normalises separators and case before comparing, so the census
does not report formatting noise as a missing bin. Worst offenders: TL1T (154), TM3E (131),
TD0S (103), TD3B (90).

---

## Analysing the results

The whole exercise comes down to two diffs:

**Bins on the floor that Shipsy doesn't know about** — filter `Scans` where
`In Shipsy Master = NO` (already highlighted). These need creating.

**Bins Shipsy lists that nobody found** — compare the captured set for a store against
`data/master/<STORE>.json`. Anything never scanned is a purge candidate, provided the walk was
complete. Check `Sessions` for the captured total against `Shipsy Master Size` before drawing
that conclusion: a store that captured 400 of 8,000 bins did not finish, and its absences mean
nothing.

---

## Commands

```bash
npm test            # 148 checks, no credentials needed
npm run setup       # build the Google Sheets tabs
npm run build-stores # re-embed the store list into public/index.html
npm run dev         # local dev at localhost:3000
```

| Suite | Covers |
|---|---|
| `test.js` | master lookups and normalisation, standard-format detection, the `/api/auth` and `/api/scan` routes, token crypto (tampering, expiry, forged secrets, cross-store access), Supabase/Sheets storage, batch limits, formula-injection hardening, and the check that server flags override anything the client claims |
| `test-ui.js` | the page driven through **real DOM events** — picker open/filter/tap/keyboard with *every fetch failing*, `?store=` pre-selection, capture and dedupe rules, camera fallback, and the whole offline path: starting with no server, queueing, reconnecting and draining the backlog, expired tokens, and finishing offline |

`test-ui.js` exists because an earlier suite called the picker's functions directly and passed
while the control was broken in the browser. Driving actual events is what catches wiring and
load-order bugs; both known regressions were re-introduced and confirmed to fail the suite
before it was accepted.

Everything runs against in-memory fakes of the storage APIs — no quota burned, no credentials
needed, safe in CI.

---

## Troubleshooting

**Store picker shows nothing.** Should not happen — the store list is embedded. If it does,
`public/index.html` was edited and the `__STORES_START__` block emptied; run
`npm run build-stores`.

**Bins all show without an IN/NOT IN SYSTEM badge.** The per-store master file did not load.
Check `public/master/<STORE>.json` was deployed. Capture still works and the sheet is still
flagged correctly — the server recomputes it.

**"Cannot reach the server" / offline banner.** There is no `/api` — you are previewing the
HTML directly. Use `npm run dev` or the deployed URL. Capture still works either way.

**Camera shows "This browser cannot scan QR codes."** `BarcodeDetector` is unavailable — iOS
Safari, or Chrome over plain HTTP. Use Chrome on Android over HTTPS. Manual entry keeps working.

**Every Sheets call returns 403.** The service account was not added as an Editor on the
spreadsheet.

---

## If GCP is blocked

If org policy stops you creating a project, the alternative is a **Google Apps Script Web App**
bound to the sheet — it runs as *you*, needs no GCP project and no service account. Keep this
frontend and repoint the two `api(...)` calls in `public/index.html` at the Apps Script URL.
Apps Script can also enforce a Workspace-domain login, which would be *stronger* than the
current open access — worth considering either way.
