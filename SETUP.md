# Turning on Redline's backend (about 5 minutes)

Until these steps are done, the site runs in **preview mode**: sample designs, and nothing leaves the visitor's browser.

## 1. Create the Supabase project

1. Go to https://supabase.com and sign up (GitHub or Google sign-in works).
2. **New project**. Name: `redline`. Set a database password (save it somewhere). Region: **Northeast Asia (Tokyo)** or **Southeast Asia (Singapore)**, closest to Taiwan. Plan: Free.
3. Wait a minute or two for it to start.

## 2. Create the tables and rules

1. Left sidebar: **SQL Editor** → **New query**.
2. Paste the whole of `supabase/schema.sql` from the repo, press **Run**. It should say "Success. No rows returned".

## 3. Allow sign-in links back to the site

1. **Authentication** → **URL Configuration**.
2. **Site URL**: `https://someone7414.github.io/redline/`
3. **Redirect URLs** → Add: `https://someone7414.github.io/redline/**`
4. Email sign-in is on by default. (Supabase's built-in mailer is limited to a few emails per hour; fine to start, and you can add your own SMTP later under Authentication → Emails.)

## 4. Send Claude two values

**Project Settings** → **API** (or **Data API**):
- **Project URL**, looks like `https://abcdefgh.supabase.co`
- **anon public** key (a long string starting `eyJ...`, or the newer `sb_publishable_...` key)

Both are designed to be public; the database rules decide what they can do. Do **not** send the `service_role` / secret key.

## 5. Make yourself admin (after your first sign-in)

Sign in on the site once, then run this in the SQL Editor with your email:

```sql
update public.profiles set is_admin = true
where id = (select id from auth.users where email = 'YOUR_EMAIL');
```

The **Reports** tab then appears in the header.

## Optional: Google sign-in

Needs a Google Cloud OAuth client: Google Cloud Console → APIs & Services → Credentials → Create OAuth client ID (Web), authorised redirect URI = the callback URL shown in Supabase → Authentication → Providers → Google. Paste the client ID and secret into that Supabase page, enable it, then set `google: true` in `assets/config.js`.

## Good to know

- The free plan pauses a project after about a week with no activity; open the dashboard and press Restore if that happens. Steady visitors keep it awake.
- Free plan storage is about 1 GB of files; uploads are capped at 20 MB each.
