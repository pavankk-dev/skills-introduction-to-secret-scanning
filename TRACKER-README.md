# Honest Distraction Tracker

A small web dashboard for logging and tracking your distractions, based on *The Focus Tonic*.

- **Log** a distraction in seconds: what pulled you away, minutes lost, whether you gave in or resisted, the trigger, and whether you used the antidote.
- **Track** it over five periods: **Day**, **Week (Mon–Fri, 5 working days)**, **Month**, **6 months** and **Year**, with ◀ ▶ to move back and forward in time.
- **See**: totals, time lost, resist rate, average per working day against your daily limit, honest-logging days, a prescription (your top distraction, its Focus Tonic page and quick dose), a trend chart, top distractions, hour of day, Threat/Cue/Fog split, a calendar heatmap (6 months and year), and the entries list.
- **Backend**: a free Supabase database (Postgres + login), or local mode with no setup.

## Files

| File | What it is |
|---|---|
| `index.html` | The page |
| `app.js` | All the logic: logging, periods, charts, storage |
| `antidotes.js` | The 40 distractions with Focus Tonic page numbers and quick doses |
| `config.js` | Your Supabase URL, key and daily limit |
| `schema.sql` | The database table and Row Level Security policies |

## Option A: try it now (local mode, no setup)

Open `index.html` in a browser. With `config.js` left empty, entries are saved in that browser only. Use **Export CSV** for backups. Later, when you connect Supabase, a banner offers to copy local entries into your cloud account.

## Option B: free cloud database with Supabase (about 10 minutes)

1. **Create a project.** Sign up at https://supabase.com and create a new project on the Free plan. Choose a region close to you (for India, Mumbai `ap-south-1`). Save the database password somewhere safe.
2. **Create the table.** In the project, open **SQL Editor → New query**, paste the whole of `schema.sql`, and click **Run**. It creates the `distractions` table, an index, Row Level Security policies (each user sees only their own rows) and a `distraction_daily` summary view. It is safe to run again.
3. **Get the URL and key.** Open **Project Settings → API Keys** and copy the **publishable key** (`sb_publishable_...`). Copy the **Project URL** (`https://<ref>.supabase.co`), shown under **Data API** or on the project's home page. Paste both into `config.js`.
   - The publishable key is designed to be public; Row Level Security protects the data.
   - **Never** put the secret key (`sb_secret_...`) or the legacy `service_role` key in `config.js`.
   - Older projects may show a legacy `anon` key instead; it works the same way, but Supabase is retiring it, so prefer the publishable key.
4. **Set up login.** Open **Authentication → Sign In / Providers** and make sure **Email** is enabled. Then open **Authentication → URL Configuration** and set **Site URL** to the address where you will host the page (step 5). This makes the confirmation email link back to your dashboard.
   - If you are the only user, you can turn off **Confirm email** for a quicker first sign-in, or create your user directly under **Authentication → Users → Add user**.
   - After your account exists, you can turn off **Allow new users to sign up** so nobody else can register.
5. **Host the page (free).** Pick one:
   - **Netlify Drop**: go to https://app.netlify.com/drop and drag the folder in. You get an `https://...netlify.app` address.
   - **GitHub Pages**: create a repository, upload the five files, then **Settings → Pages → Deploy from branch → main / root**. Your site is `https://<user>.github.io/<repo>/`.
   - **Cloudflare Pages** or **Vercel** work the same way (static site, no build step).
6. **Sign in.** Open your site, click **Create account** with your email and a password of at least 8 characters, confirm by email if asked, then sign in.

> Tip: Your own organisation's laptop policies may block unknown hosting sites. If so, use a personal device or ask IT which static hosting is approved.

## Free plan limits worth knowing

- Each free project includes a 500 MB database. Each entry is well under 1 KB, so years of logging fit easily.
- Supabase **pauses free projects after about a week with too little database activity**. Logging every working day keeps it active. If it pauses, restore it from the Supabase dashboard; your data is kept.
- Free projects have no automatic backups: use **Export CSV** every month and keep the file.

## Using it

- **Log the moment you notice.** Tap a quick pick, set the minutes, choose *gave in* or *resisted*, and click **Log it**.
- **Week view** covers Monday to Friday only. Weekend entries appear in Day, Month, 6-month and Year views.
- **Working-day averages** and the **honest logging** count use Monday to Friday, up to today.
- **Daily limit** (default 30 minutes lost per working day) is set in `config.js` as `DAILY_LIMIT_MINUTES`. The dashed line on the trend chart shows the limit for each bar (the daily limit times the working days in that bar).
- **Comparisons** (green or red text under the numbers) compare per working day with the previous period, so a half-finished week is compared fairly.
- **Export CSV** downloads every entry. **Import CSV** accepts the same columns (`logged_at, local_day, local_hour, distraction, minutes, outcome, trigger_note, antidote_used`); `distraction` must be one of the 40 names in `antidotes.js`.

## Querying your data directly (SQL)

Because it is plain Postgres, you can analyse your data in the Supabase SQL Editor. For example:

```sql
-- Minutes lost per ISO week, this year
select date_trunc('week', local_day)::date as week, sum(minutes) as minutes_lost, count(*) as entries
from public.distractions
where local_day >= date_trunc('year', current_date)
group by 1 order by 1;

-- Worst hour of the day, last 90 days
select local_hour, count(*) from public.distractions
where local_day >= current_date - 90 group by 1 order by 2 desc;
```

(The SQL Editor runs as the database owner and sees all users' rows; the website only ever sees your own.)

## Privacy

- In cloud mode your entries live in your own Supabase project. Row Level Security limits every signed-in user to their own rows, and the table refuses entries filed under another user's id.
- Nothing is sent anywhere else. The page loads two libraries from the jsDelivr CDN: `d3` (charts) and `@supabase/supabase-js` (database client).
