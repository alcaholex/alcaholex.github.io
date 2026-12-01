"""Upload build/ to the R2 bucket and deploy the Worker.

    python deploy.py             upload new/changed files, then deploy the Worker
    python deploy.py --dry-run   list what would be uploaded
    python deploy.py --no-worker skip the Worker deploy
    python deploy.py --prune     also delete bucket files the current build no longer uses

Credentials come from .env (see the comments there).
"""
import argparse
import hashlib
import os
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUT = ROOT / "build"
BUCKET = "3004a-notebook"
TYPES = {".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8",
         ".json": "application/json; charset=utf-8", ".webmanifest": "application/manifest+json",
         ".avif": "image/avif", ".webp": "image/webp", ".pdf": "application/pdf"}
# Uploaded last, in this order, so a new index.html never points at files that aren't there yet.
LAST = ["manifest.webmanifest", "sw.js", "index.html"]


def load_env():
    env = {}
    for line in (ROOT / ".env").read_text("utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            env[k.strip()] = v.strip()
    missing = [k for k in ("CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_API_TOKEN", "R2_ACCESS_KEY_ID", "R2_SECRET_ACCESS_KEY") if not env.get(k)]
    if missing:
        sys.exit(f"fill in {', '.join(missing)} in {ROOT / '.env'}")
    return env


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("--no-worker", action="store_true")
    ap.add_argument("--prune", action="store_true")
    args = ap.parse_args()
    if not (OUT / "index.html").exists():
        sys.exit("no build/ — run build.py first")
    env = load_env()

    import boto3
    s3 = boto3.client("s3", endpoint_url=f"https://{env['CLOUDFLARE_ACCOUNT_ID']}.r2.cloudflarestorage.com",
                      aws_access_key_id=env["R2_ACCESS_KEY_ID"], aws_secret_access_key=env["R2_SECRET_ACCESS_KEY"],
                      region_name="auto")

    remote = {}
    for page in s3.get_paginator("list_objects_v2").paginate(Bucket=BUCKET):
        for o in page.get("Contents", []):
            remote[o["Key"]] = o["ETag"].strip('"')

    local = {p.relative_to(OUT).as_posix(): p for p in OUT.rglob("*") if p.is_file()}
    todo = []
    for key, p in local.items():
        if key in remote and key.split("/")[0] in ("p", "d", "dl"):
            continue  # content-hashed: same name, same bytes
        if key in remote and remote[key] == hashlib.md5(p.read_bytes()).hexdigest():
            continue
        todo.append(key)
    todo.sort(key=lambda k: LAST.index(k) if k in LAST else -1)
    first, last = [k for k in todo if k not in LAST], [k for k in todo if k in LAST]
    size = sum(local[k].stat().st_size for k in todo)
    print(f"{len(todo)} of {len(local)} files to upload ({size / 1e6:.1f} MB)")

    stale = sorted(set(remote) - set(local)) if args.prune else []
    if args.dry_run:
        for k in todo:
            print("  upload", k)
        for k in stale:
            print("  delete", k)
        return

    def up(key):
        p = local[key]
        s3.upload_file(str(p), BUCKET, key, ExtraArgs={"ContentType": TYPES.get(p.suffix, "application/octet-stream")})

    with ThreadPoolExecutor(8) as ex:
        for n, _ in enumerate(ex.map(up, first), 1):
            if n % 200 == 0:
                print(f"  {n}/{len(first)}", flush=True)
    for k in last:
        up(k)
    print("upload done")

    for i in range(0, len(stale), 1000):
        s3.delete_objects(Bucket=BUCKET, Delete={"Objects": [{"Key": k} for k in stale[i:i + 1000]]})
    if stale:
        print(f"deleted {len(stale)} stale files")

    if not args.no_worker:
        e = {**os.environ, "CLOUDFLARE_API_TOKEN": env["CLOUDFLARE_API_TOKEN"], "CLOUDFLARE_ACCOUNT_ID": env["CLOUDFLARE_ACCOUNT_ID"]}
        subprocess.run("npx --yes wrangler@4 deploy", cwd=ROOT / "worker", env=e, shell=True, check=True)


if __name__ == "__main__":
    main()
