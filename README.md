# eatliaomah

A small food-review site for friends: log where you ate, when, the rating, what you ordered, your thoughts and photos. Search to see if anyone has been somewhere, see who ate at each place, like and comment, and keep a "want to go" list. Chinese and English UI.

Static site (no build step) on Netlify + Supabase (auth, Postgres, storage).

## Files
- `index.html`, `styles.css`, `app.js`, `i18n.js` — the site
- `config.js` — Supabase Project URL + publishable key (public by design; Row Level Security protects data)
- `supabase/schema.sql` — run once in Supabase SQL Editor: tables, security rules, invite code, admin, photo bucket

## Setup
1. Supabase: create a project, run `supabase/schema.sql` in SQL Editor, turn off "Confirm email" (Authentication > Sign In / Providers > User Signups).
2. Put the Project URL and publishable key in `config.js`.
3. Netlify: Add new site > Import from GitHub > this repo. Leave build command empty, publish directory `.`.
4. Open the site and register first: **the first account becomes admin**. Default invite code is `eatliaomah2026`; change it on the Me page.

## Rules
- Only people with the invite code can sign up.
- Everyone logged in sees everything; people edit/delete only their own reviews and comments. Admins can edit/delete any review or comment and manage the invite code and admins.
- Any member can fix a restaurant's name, area, map link or pinned location.
- Log in with username or email. Note: the username lookup returns the email for a username, so usernames aren't secret.

## Map mode (later)
Restaurants already store `lat`/`lng` (set with "use my current location"). A map page can use Leaflet + OpenStreetMap tiles (free) to show a pin per restaurant.
