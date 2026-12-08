# Redline

CAD peer review for engineering students. Post an STL, STEP or PDF drawing; other students pin comments on the geometry and score it on a four-point rubric (manufacturability, tolerances and fits, drawing standards, design intent). Give one review to post one design.

- Static site on GitHub Pages, plain JS modules, no framework.
- three.js for STL, occt-import-js (OpenCascade in WebAssembly) for STEP, pdf.js for drawings. Copied into `vendor/` by CI from `package.json`.
- Supabase for sign-in (email link, optional Google), Postgres and file storage. All rules live in `supabase/schema.sql` (row level security).
- `assets/config.js` holds the Supabase URL and anon key. Empty = preview mode with sample data in localStorage (`assets/demo-seed.js`, files from `_build/samples.py`).
- English and Traditional Chinese (`assets/i18n.js`).

Setup: see `SETUP.md`.
