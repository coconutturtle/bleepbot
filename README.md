# Bleep Logger

A lightweight, low-friction hospital bleep logger built for quick one-tap logging from iOS.

**Pipeline:** `Apple Shortcut ("Log bleep")` → `Cloudflare Worker (/log)` → `Cloudflare D1 (shift counter)` + `Google Sheets (permanent log)`

> **Information Governance Rule:** Never log patient-identifiable data (PID). Only log role, bleep source, and timestamp.

---

## How It Works

1. **Trigger (iOS):** The user runs the **Log bleep** Apple Shortcut and picks who bleeped (e.g. `ED referral`, `Ward`, `Other referral`).
2. **Ingest & Count (Cloudflare Worker):** The Shortcut sends a `GET` request to `/log` with `key`, `role`, and `source`.
   - The Worker checks Cloudflare D1 (`shortcut_bleeps`) for the most recent bleep from that `role` (case-insensitive).
   - **Per-user 8-hour shift reset:** If the user's last bleep was within the last **8 hours**, `shift_count` increments by `+1`. If **8+ hours** have passed since their last bleep, `shift_count` resets to `1`.
   - Each user (`role`) maintains their own independent running shift total, supporting variable shift start/end times.
3. **Log & Respond:**
   - The Worker inserts the row into D1 and returns plain text: `Logged <source> (<role>: #<shiftCount> this shift)`, which iOS displays as a notification.
   - In the background (`ctx.waitUntil`), the Worker `POST`s the JSON payload to a Google Apps Script web app, which appends a row to Google Sheets.

*(Note: Legacy Telegram bot code/notifications are deprecated and no longer required.)*

---

## 1. Cloudflare Worker Setup

### Files
- `src/index.ts` — Main Worker handling `GET /` (health check) and `GET /log`.
- `wrangler.toml` — Worker config and D1 database binding (`DB` → `bleep-db`).

### D1 Database Schema
The Worker expects a D1 table named `shortcut_bleeps`:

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
| --- | --- |
| `SECRET_KEY` | Shared secret checked against `?key=...` and forwarded to Google Apps Script |
| `GOOGLE_SCRIPT_URL` | Deployed Google Apps Script Web App URL (`.../exec`) |

```bash
npx wrangler secret put SECRET_KEY
npx wrangler secret put GOOGLE_SCRIPT_URL
```

### API Endpoint
```text
GET https://<your-worker>.workers.dev/log?key=<SECRET_KEY>&role=<ROLE>&source=<SOURCE>
```

- **Timezone:** Timestamps formatted in `Europe/London` (`HH:mm` and `YYYY-MM-DD`).
- **Response (`200 OK`):** `Logged <source> (<role>: #<shiftCount> this shift)`

---

## 2. Google Sheets & Apps Script Setup

1. Create a Google Sheet and open **Extensions → Apps Script**.
2. Paste the following code and set `SECRET_KEY` to match the Cloudflare Worker secret:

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

---

## 3. Apple Shortcut Setup ("Log bleep")

Each user installs the Shortcut on their iPhone and sets their own role once:

1. **Text:** Enter the user's role/name (e.g. `T&O SHO`).
2. **URL Encode:** Encode the Text from Step 1.
3. **Choose from Menu** (Prompt: `Who bleeped`):
   - `ED referral`
   - `Ward`
   - `Other referral`
   *(Inside each menu item, place a Text action with that label, or use Menu Result after End Menu.)*
4. **URL Encode:** Encode the chosen source.
5. **URL:** `https://<your-worker>.workers.dev/log?key=<SECRET_KEY>&role=[Encoded Role]&source=[Encoded Source]`
6. **Get Contents of URL** (Method: `GET`).
7. **Show Notification:** Display Contents of URL.

---

## 4. Deployment

### Manual Deploy (Local)
```bash
npm install
npx wrangler deploy
```

### Automatic Deploy (GitHub → Cloudflare)
Connect this repository in **Cloudflare Dashboard → Workers & Pages → bleep-bot → Settings → Build / Git Integration**:

- **Branch:** `main`
- **Deploy command:** `npx wrangler deploy`

Every `git push` to `main` will automatically deploy to Cloudflare without overwriting environment secrets.
