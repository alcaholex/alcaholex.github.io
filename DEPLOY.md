# Deploying to alex.li

The site is hosted on Infomaniak (Basic web page / Starter plan) at **https://alex.li**. Deploys are automatic: every push to `main` builds the site and uploads it.

## Everyday deploy

```
git add -A
git commit -m "what changed"
git push
```

That's it. Pushing to `main` runs the GitHub Actions workflow (`.github/workflows/nextjs.yml`), which:

1. builds the static site into `out/` (`next build`),
2. uploads `out/` to Infomaniak over FTP, sending only files that changed since the last deploy,
3. publishes the same build to GitHub Pages.

A deploy takes a couple of minutes. Watch it under the repo's **Actions** tab: https://github.com/alcaholex/alcaholex.github.io/actions

To redeploy without changing anything, open **Actions → Deploy Next.js site to Pages → Run workflow**.

## Before pushing

- Run `npm run build` locally if you've changed anything big. If the build fails on your machine, it will fail on GitHub too and nothing gets deployed.
- **Close any terminal that's inside `out/`.** On Windows the build deletes `out/` first and fails with `EBUSY` if a shell is sitting in it.
- **Watch the size.** The Starter plan has **10 MB** of storage and the site is about 6 MB. New art, models or project images eat into the remaining ~4 MB. Check with `npm run build`, then look at the size of the `out/` folder.

## How it's set up

### GitHub secrets

The workflow logs in to Infomaniak with four repository secrets, set at https://github.com/alcaholex/alcaholex.github.io/settings/secrets/actions:

| Secret | Value |
|---|---|
| `FTP_SERVER` | FTP host from Infomaniak (ends in `.infomaniak.ch`) |
| `FTP_USERNAME` | FTP account username |
| `FTP_PASSWORD` | FTP account password |
| `FTP_SERVER_DIR` | `./` (the FTP account's top folder is the site's folder) |

The host and username are on Infomaniak's **Web & Domains → portfolio site → FTP** page. Infomaniak never shows the password again, so if it's lost, reset it there and update `FTP_PASSWORD`. Once saved, GitHub won't show a secret's value either, but you can overwrite it.

### Files on the server

- `.ftp-deploy-sync-state.json` on the server records what was uploaded last time. Each deploy compares against it, uploads what changed, and deletes files the site no longer has. **Don't delete it.** Without it, the next deploy re-uploads the whole site.
- Files you add to the server by hand aren't in that record, so deploys leave them alone.
- `.ftpquota` is Infomaniak's own file. Leave it alone.
- `public/.htaccess` is deployed with the site and makes missing pages show the site's own 404 page.

### HTTPS

The free Let's Encrypt certificate covers `alex.li` and `www.alex.li`. Infomaniak renews it automatically; it's managed under **SSL certificate** in the site's sidebar. Visitors who type `http://alex.li` aren't redirected to HTTPS yet. To fix that, turn on Infomaniak's HTTPS redirect option on the SSL page.

## When a deploy fails

Open the failed run in **Actions** and expand the **Deploy to Infomaniak** step.

| Error in the log | Cause | Fix |
|---|---|---|
| `530 Login authentication failed` | Wrong username or password in the secrets | Reset the FTP password in Infomaniak, then paste the username and password into the secrets again. Copy them rather than typing; `l` and `1` look alike in the username. |
| `500 This security scheme is not implemented` | The workflow was switched to `protocol: ftps` | This host only supports plain FTP. Set `protocol: ftp` in the workflow. |
| Quota or disk-full error | Over the 10 MB storage limit | Shrink or remove images and models, or upgrade the Infomaniak plan. |
| The **Build with Next.js** step failed | The code doesn't build | Run `npm run build` locally and fix the error it shows. |

**A failed upload also blocks GitHub Pages.** Both deploys use the same build job, so if the Infomaniak step fails, GitHub Pages doesn't update either.

## Manual upload (fallback)

If GitHub Actions is down or you need to upload by hand:

1. Run `npm run build`.
2. Connect to the FTP host with an FTP app like FileZilla, using the same username and password as the secrets, port 21, plain FTP.
3. Upload everything **inside** `out/` into the top folder, so that `index.html` sits at the top level, not inside an `out` folder.
