# Al Ehsan Pre-School — Fee Management (open-source PWA)

A fee management app for Al Ehsan Pre-School and its online classes. It opens in any browser and can be **installed like an app** on Android, iPhone, Windows and Mac. Everything runs on open-source tools: plain HTML/JS on the front, **Supabase** (open-source Postgres) for login and data.

## What you need (all free to start)
1. A **Supabase** account — https://supabase.com (database + login)
2. A **Netlify** or **Vercel** account — https://netlify.com (hosting the website)

## Setup — about 15 minutes

### 1. Create the database
1. In Supabase click **New project**. Pick region **Mumbai (ap-south-1)**, set a strong database password, and save it.
2. Open **SQL Editor → New query**, paste the whole of `supabase/schema.sql`, and click **Run**.
3. Open **Authentication → Sign In / Providers → Email**, keep Email on and turn **Confirm email OFF** (staff sign in with phone number + password; no emails are sent).

### 2. Connect the app
1. In Supabase open **Project Settings → API**.
2. Copy the **Project URL** and the **anon public** key into `config.js`.
3. Never put the `service_role` key in any file of this app.

### 3. Put it online
- **Netlify:** log in → **Add new site → Deploy manually** → drag this whole folder onto the page. You get a link like `al-ehsan-fees.netlify.app`. You can connect your own domain later.
- **Vercel:** `vercel deploy` from this folder, or import it from GitHub.

### 4. First login = Admin
Open the site, tap **Create account** and register the principal **first** with name, work, phone number and a new password. The first account becomes Admin automatically. No email or confirmation is needed. After that:
- Other staff create their own accounts on the same login screen. They see nothing until an Admin gives them a role in **User Management**.
- Roles: **Admin** (maximum 2), **Cashier**, **Management viewer** (read only).
- Once all staff accounts exist, you can turn off new sign-ups in Supabase: **Authentication → Sign In / Providers → Allow new users to sign up**.

### 5. Install on phones and computers
- **Android / Chrome / Edge:** open the site → browser menu → **Install app** (or **Add to Home screen**).
- **iPhone / iPad:** open in **Safari** → Share → **Add to Home Screen**.

## Start using it
1. **Settings:** school name, address, phone, programs (`School, Online`), receipt prefix. The logo is already the Al Ehsan Academy logo, and an Admin can change it.
2. **Academic Years**, then **Classes** (choose a program for each class: School or Online).
3. **Fee Categories**, then **Fee Structure** (amount per year and class).
4. **Data Import** for the register data, or add students one by one.
5. **Student Fee Assignments** to bill a class, then **Collect Fee** for each payment, which makes the receipt.

## Security (how it is enforced)
- Every rule is checked **inside the database** (Row Level Security in `schema.sql`), not just hidden in the screen.
- Payments, receipts, refunds, invoices and audit logs **cannot be deleted** through the app. Mistakes are corrected by **reversal**, and the receipt then shows REVERSED.
- Receipt, invoice and student numbers come from a locked database counter (`next_number`), so two cashiers can never get the same number.
- Every change is also copied to `docs_history`, a full trail that only Admins can read.
- Money is stored as whole **paise** (integers). There is no floating-point arithmetic.

## Backups
- In the app: **Settings → Download full backup** (a JSON file). Do this weekly and keep copies off-site.
- Supabase free projects have no automatic backups and are **paused after 1 week without use**. For daily automatic backups, use the Pro plan, or schedule `pg_dump` with your database password.

## WhatsApp
- **Manual sharing works now.** The button opens WhatsApp with the parent's number and a message, and you attach the downloaded receipt PNG.
- **Automatic sending** (WhatsApp Business Cloud API) needs a Meta Business account, an approved template and a server function holding the token, for example a Supabase Edge Function. It is **not active** in this version. The API IDs fields in Settings are kept ready for it.

## Files
| File | What it is |
|---|---|
| `index.html` | The whole app (same code as the Claude artifact version) |
| `backend.js` | Connects the app to Supabase (login, data, live updates, numbering) |
| `config.js` | Your Supabase URL + anon key |
| `supabase/schema.sql` | Database table, roles and security rules |
| `manifest.webmanifest`, `sw.js`, `icons/` | Make it installable and let the app screen open offline |

## Licence
MIT — free to use, change and share.
