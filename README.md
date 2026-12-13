# Bleep Logger

A lightweight, low-friction hospital bleep logger built for quick one-tap logging from iOS.

**Pipeline:**
`Apple Shortcut ("Log bleep")` → `Cloudflare Worker (/log)` → `Cloudflare D1 (shift counter)` + `Google Sheets (permanent log & 12h counters)`

> **Information Governance Rule:** Never log patient-identifiable data (PID). Only log role, bleep source, and timestamp.

---

## How It Works

1. **Trigger (iOS):** The user runs the **Log bleep** Apple Shortcut and picks who bleeped (`ED referral`, `Ward`, or `Other referral`).
2. **Ingest & Count (Cloudflare Worker):** The Shortcut sends a `GET` request to `/log` with `key`, `role`, and `source`.
   - The Worker checks Cloudflare D1 (`shortcut_bleeps`) for the most recent bleep from that `role` (case-insensitive).
   - **Per-user 8-hour shift reset:** If the user's last bleep was within the last **8 hours**, `shift_count` increments by `+1`. If **8+ hours** have passed since their last bleep, `shift_count` resets to `1`.
   - Each user (`role`) maintains their own independent running shift total, supporting variable shift start/end times.
3. **Log & Respond:**
   - The Worker inserts the row into D1 and returns plain text: `Logged <source> (<role>: #<shiftCount> this shift)`, which iOS displays as a notification.
   - In the background (`ctx.waitUntil`), the Worker `POST`s the JSON payload to a Google Apps Script web app, which appends a row to Google Sheets.

---

## 1. Cloudflare Worker Setup

### Files
- `src/index.ts` — Main Worker handling `GET /` (health check) and `GET /log`.
- `schema.sql` — D1 table schema (`shortcut_bleeps`).
- `wrangler.toml` — Worker config and D1 database binding (`DB` → `bleep-db`).

### D1 Database Schema
```sql
CREATE TABLE IF NOT EXISTS shortcut_bleeps (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL,
  source TEXT NOT NULL,
  shift_count INTEGER NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
```

### Environment Secrets (Cloudflare Dashboard / Wrangler)
Set these as encrypted secrets on the Worker (never commit them to Git):

| Variable | Purpose |
| :--- | :--- |
| `SECRET_KEY` | Shared secret checked against `?key=...` and forwarded to Google Apps Script |
| `GOOGLE_SCRIPT_URL` | Deployed Google Apps Script Web App URL (`.../exec`) |

```bash
npx wrangler secret put SECRET_KEY
npx wrangler secret put GOOGLE_SCRIPT_URL
```

### API Endpoint
`GET https://<your-worker>.workers.dev/log?key=<SECRET_KEY>&role=<ROLE>&source=<SOURCE>`

- **Timezone:** Timestamps formatted in `Europe/London` (`HH:mm` and `YYYY-MM-DD`).
- **Response (`200 OK`):** `Logged <source> (<role>: #<shiftCount> this shift)`

---

## 2. Google Sheets & Apps Script Setup

1. Create a Google Sheet and set **File → Settings → Time zone** to **London (GMT/BST)**.
2. Open **Extensions → Apps Script**, paste the code below, and set `SECRET_KEY` to match the Cloudflare Worker secret:

```javascript
const SECRET_KEY = "YOUR_SECRET_KEY";

function doPost(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return ContentService.createTextOutput("Busy").setMimeType(ContentService.MimeType.TEXT);
  }

  try {
    const data = JSON.parse(e.postData.contents);
    if (data.key !== SECRET_KEY) {
      return ContentService.createTextOutput("Unauthorized").setMimeType(ContentService.MimeType.TEXT);
    }

    const sheet = SpreadsheetApp.getActiveSpreadsheet().getActiveSheet();
    if (sheet.getLastRow() === 0) {
      sheet.appendRow(["Date", "Time", "Role", "Source", "Shift Count", "ISO Timestamp"]);
    }

    sheet.appendRow([
      data.date,
      data.time,
      data.role,
      data.source || "Unspecified",
      data.count,
      data.iso
    ]);

    return ContentService.createTextOutput("OK").setMimeType(ContentService.MimeType.TEXT);
  } finally {
    lock.releaseLock();
  }
}
```

3. Click **Deploy → New deployment → Web app**:
   - **Execute as:** Me
   - **Who has access:** Anyone
4. Copy the Web App URL and save it as `GOOGLE_SCRIPT_URL` in Cloudflare.

### Live Last-12-Hours Counters (Google Sheets)
Paste these formulas into any empty cells (e.g. columns `H` and `I`) to track bleeps over the last 12 hours (`A` = Date, `B` = Time, `D` = Source):

| Label | Formula |
| :--- | :--- |
| **ED referral (12h)** | `=IFERROR(ROWS(FILTER(D2:D, D2:D="ED referral", (A2:A+B2:B)>=NOW()-0.5)), 0)` |
| **Ward (12h)** | `=IFERROR(ROWS(FILTER(D2:D, D2:D="Ward", (A2:A+B2:B)>=NOW()-0.5)), 0)` |
| **Other referral (12h)** | `=IFERROR(ROWS(FILTER(D2:D, D2:D="Other referral", (A2:A+B2:B)>=NOW()-0.5)), 0)` |
| **Total (12h)** | `=IFERROR(ROWS(FILTER(D2:D, (A2:A+B2:B)>=NOW()-0.5)), 0)` |

---

## 3. Apple Shortcut Setup ("Log bleep")

No local shift timer is needed—Cloudflare handles the 8-hour shift reset automatically.

1. **Text:** Enter the user's role/name (e.g. `T&O SHO`).
2. **URL Encode:** Encode the `Text` from Step 1.
3. **Choose from Menu** (Prompt: `Who bleeped`) with options `ED referral`, `Ward`, `Other referral`:
   - Place a **Text** action inside each menu branch containing that option's exact label so `Menu Result` outputs it. *(Alternatively, use a **List** + **Choose from List** action.)*
4. **URL Encode:** Encode `Menu Result`.
5. **URL:** `https://<your-worker>.workers.dev/log?key=<SECRET_KEY>&role=[Encoded Role]&source=[Encoded Source]`
6. **Get Contents of URL** (Method: `GET`).
7. **Show Notification:** Display `Contents of URL`.

---

## 4. Deployment

### Manual Deploy (Local)
```bash
npm install
npx wrangler deploy
```

### Automatic Deploy (GitHub → Cloudflare)
Connect this repository in **Cloudflare Dashboard → Workers & Pages → `bleep-bot` → Settings → Build / Git Integration**:
- **Branch:** `main`
- **Deploy command:** `npx wrangler deploy`
