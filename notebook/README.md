# 3004A engineering notebook reader

A fast, low-bandwidth web reader for the team's engineering notebook PDF, served at **https://alex.li/3004a-engineering-notebook/**. Each page is served as small images. Readers only download the pages they look at, and the notebook works offline once viewed.

This folder is separate from the portfolio site. Pushing the portfolio never touches the notebook, and the reverse.

## Updating the notebook

1. Export the new PDF and save it as `notebook/source/notebook.pdf`, replacing the old one.
2. Build:
   ```
   cd notebook
   python build.py
   ```
   Pages whose content didn't change are reused from `cache/`, so a re-run takes seconds plus the time to encode the pages that changed.
3. If the build stops with `chapter "…": no top-level heading titled "…"`, a heading that starts a chapter was renamed. Fix its `starts_at` in `notebook.json`.
4. Check it locally:
   ```
   node serve.mjs
   ```
   Then open http://localhost:8787/3004a-engineering-notebook/
5. Deploy:
   ```
   python deploy.py --dry-run   # shows what will be uploaded
   python deploy.py
   ```
   Only new or changed files are uploaded.

## What's where

| Path | What it is |
|---|---|
| `notebook.json` | Title, chapter groupings for the PDF downloads, table-of-contents fixes |
| `build.py` | PDF → page images, text, table of contents, compressed PDFs, reader page |
| `reader/` | Reader source: `index.html` template, `app.js`, `app.css`, `sw.js` (offline cache) |
| `worker/` | Cloudflare Worker that serves the reader from the R2 bucket, with its config |
| `serve.mjs` | Local server that sends the same headers as the Worker |
| `deploy.py` | Uploads `build/` to R2 and deploys the Worker |
| `test.mjs` | Throttled load tests, offline test and screenshots (`node test.mjs [url] --shots <dir>`) |
| `source/`, `cache/`, `build/`, `.env` | Not in git: the PDF, encoded pages, build output, Cloudflare credentials |

## How it's hosted

- **Files:** stored in the Cloudflare R2 bucket `3004a-notebook`.
- **Serving:** the Worker `3004a-notebook` answers `alex.li/3004a-engineering-notebook*`. It serves files from the bucket, caches them at Cloudflare's edge, and answers range requests for the PDFs. The rest of alex.li still comes from Infomaniak.
- **Caching:** images and data files have content hashes in their names and are cached forever. `index.html` and `sw.js` are re-checked on every visit.
- **Limits:** the Workers free plan allows 100,000 requests a day, and R2's free tier holds 10 GB. The notebook uses about 120 MB.

## Settings

Image quality is set at the top of `build.py`:

- **Images:** AVIF at quality 55, with WebP at quality 65 as the fallback.
- **Widths:** 320 px (thumbnail / slow networks), 1000 px (normal) and 1800 px (zoom).
- **Downloadable PDF:** photos are reduced to 150 dpi, JPEG quality 75.

Changing any of these re-encodes every page on the next build.
