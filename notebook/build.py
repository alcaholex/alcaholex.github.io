"""Build the notebook reader into notebook/build/.

    python build.py [path/to/notebook.pdf]     (default: source/notebook.pdf)

Re-runs are cheap: each page's encoded images are cached under cache/ keyed by a
hash of its rendered pixels, so only pages whose content changed are re-encoded,
and unchanged pages keep the same content-hashed filenames (nothing to re-upload).
"""
import argparse
import base64
import hashlib
import io
import json
import os
import re
import shutil
import sys
import time
from concurrent.futures import ProcessPoolExecutor
from pathlib import Path

import pikepdf
import pymupdf
from PIL import Image

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / "cache"
OUT = ROOT / "build"
READER = ROOT / "reader"
CONFIG = json.loads((ROOT / "notebook.json").read_text("utf-8"))

WIDTHS = {"t": 320, "r": 1000, "z": 1800}
AVIF_Q, AVIF_SPEED, WEBP_Q = 55, 5, 65
PLACEHOLDER_W = 20
CHUNK = 20
PDF_DPI, PDF_JPEG_Q = 150, 75
# Bump when encoding settings change, so cached pages are re-encoded.
ENCODE_VERSION = f"v1-{AVIF_Q}-{AVIF_SPEED}-{WEBP_Q}-{WIDTHS}"

pymupdf.TOOLS.mupdf_display_errors(False)


def sha(data, n=16):
    return hashlib.sha256(data).hexdigest()[:n]


def roman(n):
    out = ""
    for v, s in ((1000, "m"), (900, "cm"), (500, "d"), (400, "cd"), (100, "c"), (90, "xc"),
                 (50, "l"), (40, "xl"), (10, "x"), (9, "ix"), (5, "v"), (4, "iv"), (1, "i")):
        while n >= v:
            out, n = out + s, n - v
    return out


# ---- per-page rendering (runs in worker processes) ----

_doc = None


def _init(src):
    global _doc
    pymupdf.TOOLS.mupdf_display_errors(False)
    _doc = pymupdf.open(src)


def _render(page, width):
    z = width / page.rect.width
    pix = page.get_pixmap(matrix=pymupdf.Matrix(z, z), alpha=False)
    return Image.frombytes("RGB", (pix.width, pix.height), pix.samples)


def _encode(im, fmt):
    b = io.BytesIO()
    if fmt == "avif":
        im.save(b, "AVIF", quality=AVIF_Q, speed=AVIF_SPEED)
    else:
        im.save(b, "WEBP", quality=WEBP_Q, method=6)
    return b.getvalue()


def page_job(i):
    page = _doc[i]
    reader = _render(page, WIDTHS["r"])
    key = sha(reader.tobytes() + ENCODE_VERSION.encode(), 24)
    d = CACHE / "pages" / key
    meta_path = d / "meta.json"
    if meta_path.exists():
        return i, json.loads(meta_path.read_text()), True
    d.mkdir(parents=True, exist_ok=True)
    files = {}
    for size, w in WIDTHS.items():
        im = reader if size == "r" else _render(page, w)
        for fmt in ("avif", "webp"):
            data = _encode(im, fmt)
            name = f"{sha(data)}.{fmt}"
            (d / name).write_bytes(data)
            files[f"{size}.{fmt}"] = name
    ph = reader.resize((PLACEHOLDER_W, round(PLACEHOLDER_W * reader.height / reader.width)), Image.BOX)
    b = io.BytesIO()
    ph.save(b, "WEBP", quality=30)
    meta = {"key": key, "files": files, "ph": "data:image/webp;base64," + base64.b64encode(b.getvalue()).decode()}
    meta_path.write_text(json.dumps(meta))
    return i, meta, False


# ---- whole-document steps (main process) ----

def page_labels(doc):
    """Printed page numbers (a bare number at the bottom of the page); unnumbered front matter gets roman numerals."""
    found = []
    for p in doc:
        h, num = p.rect.height, None
        for b in p.get_text("blocks"):
            t = b[4].strip()
            if b[1] > h * 0.88 and re.fullmatch(r"\d{1,4}", t):
                num = t
        found.append(num)
    first = next((i for i, n in enumerate(found) if n), len(found))
    labels, prev = [], None
    for i, n in enumerate(found):
        if i < first:
            lab = roman(i + 1)
        elif n:
            lab = n
        else:
            lab = str(int(prev) + 1) if prev and prev.isdigit() else f"pdf{i + 1}"
        prev = lab
        labels.append(lab)
    seen = set()
    for i, lab in enumerate(labels):
        if lab in seen:
            labels[i] = f"pdf{i + 1}"
        seen.add(labels[i])
    return labels


def page_text(page):
    t = page.get_text("text").replace("​", "")
    t = re.sub(r"[ \t]+", " ", t)
    return re.sub(r"\s*\n\s*", "\n", t).strip()


def _norm(s):
    return re.sub(r"[^a-z0-9]", "", s.lower())


def broken_link_targets(doc, toc, labels):
    """Google Docs exports some contents links pointing at named destinations that don't exist in the PDF.
    Resolve those from the entry's own text: the bookmark with the same title nearest the printed page number,
    else a page containing that heading text, else the printed page itself. Returns {(page, nameddest): page}."""
    texts, out = None, {}
    for i, p in enumerate(doc):
        groups = {}
        for ln in p.get_links():
            if ln["kind"] == pymupdf.LINK_NAMED and ln.get("page", -1) < 0:
                groups.setdefault(ln.get("nameddest"), []).append(ln["from"])
        for nd, rects in groups.items():
            full = " ".join(re.sub(r"\s+", " ", p.get_textbox(r)).strip() for r in rects)
            m = re.match(r"(.*?)[\s.…]*(\d+)\s*$", full)
            key = _norm(m.group(1) if m else full)
            want = labels.index(m.group(2)) if m and m.group(2) in labels else None
            if not key:
                continue
            if want is None:
                continue
            # Printed contents numbers run up to a few pages low when the doc's TOC wasn't refreshed, and titles
            # like "Challenges:" repeat all over, so only look a few pages around the printed number.
            near = range(max(0, want - 1), min(len(doc), want + 5))
            cands = [e[2] for e in toc if _norm(e[1]) == key and e[2] in near]
            if not cands:
                if texts is None:
                    texts = [_norm(q.get_text()) for q in doc]
                cands = [j for j in near if key in texts[j]]
            out[(i, nd)] = min(cands, key=lambda j: abs(j - want - 1)) if cands else want
    return out


def page_links(page, fallback):
    w, h = page.rect.width, page.rect.height
    out = []
    for ln in page.get_links():
        r = ln["from"]
        box = [round(r.x0 / w, 4), round(r.y0 / h, 4), round(r.width / w, 4), round(r.height / h, 4)]
        name = re.sub(r"\s+", " ", page.get_textbox(r)).strip()[:120]
        target = ln.get("page", -1)
        if ln["kind"] == pymupdf.LINK_NAMED and target < 0:
            target = fallback.get((page.number, ln.get("nameddest")), -1)
        if ln["kind"] in (pymupdf.LINK_GOTO, pymupdf.LINK_NAMED) and target >= 0:
            out.append(box + [target, name])
        elif ln["kind"] == pymupdf.LINK_URI and ln.get("uri", "").startswith(("http://", "https://", "mailto:")):
            out.append(box + [ln["uri"], name])
    return out


def clean_toc(doc):
    drop, rename = set(CONFIG["toc_drop"]), CONFIG["toc_rename"]
    toc = []
    for level, title, page in doc.get_toc():
        title = re.sub(r"\s+", " ", title.replace("​", " ")).strip()
        title = rename.get(title, title)
        if title and title not in drop and page >= 1:
            toc.append([level, title, page - 1])
    return toc


def chapter_ranges(toc, n):
    starts = []
    for ch in CONFIG["chapters"]:
        hit = next((e for e in toc if e[0] == 1 and e[1] == ch["starts_at"]), None)
        if hit is None:
            sys.exit(f'chapter "{ch["title"]}": no top-level heading titled "{ch["starts_at"]}" (edit notebook.json)')
        starts.append(hit[2])
    if starts != sorted(starts):
        sys.exit("chapters in notebook.json are out of page order")
    starts[0] = 0
    ends = [s - 1 for s in starts[1:]] + [n - 1]
    return [(ch["title"], a, b) for ch, a, b in zip(CONFIG["chapters"], starts, ends)]


def linearize(src, dst):
    with pikepdf.open(src) as p:
        p.save(dst, linearize=True, compress_streams=True,
               object_stream_mode=pikepdf.ObjectStreamMode.generate)


def build_pdfs(src, src_hash, toc, chapters):
    key = sha(f"{src_hash}{PDF_DPI}{PDF_JPEG_Q}{json.dumps(chapters)}".encode(), 24)
    d = CACHE / "pdf" / key
    index = d / "index.json"
    if index.exists():
        return d, json.loads(index.read_text())
    d.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open(src)
    doc.rewrite_images(dpi_threshold=PDF_DPI + 10, dpi_target=PDF_DPI, quality=PDF_JPEG_Q)
    doc.save(d / "small.pdf", garbage=4, deflate=True)
    small = pymupdf.open(d / "small.pdf")
    linearize(d / "small.pdf", d / "full.pdf")
    items = [{"title": "full notebook", "file": "full.pdf", "slug": "", "pages": small.page_count}]
    for k, (title, a, b) in enumerate(chapters, 1):
        part = pymupdf.open()
        part.insert_pdf(small, from_page=a, to_page=b)
        try:
            part.set_toc([[lvl, t, p - a + 1] for lvl, t, p in toc if a <= p <= b])
        except ValueError:
            pass  # bookmarks that don't nest cleanly inside the chapter: ship it without an outline
        part.save(d / "part.pdf", garbage=4, deflate=True)
        part.close()
        name = f"ch{k}.pdf"
        linearize(d / "part.pdf", d / name)
        slug = re.sub(r"[^a-z0-9]+", "-", title.lower()).strip("-")
        items.append({"title": title, "file": name, "slug": f"-{k}-{slug}", "pages": b - a + 1, "first": a})
    small.close()
    (d / "part.pdf").unlink()
    (d / "small.pdf").unlink()
    index.write_text(json.dumps(items))
    return d, items


def put(rel, data):
    """Write data to OUT/rel (rel may contain {h} for a content hash); returns the final relative path."""
    rel = rel.replace("{h}", sha(data))
    p = OUT / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    return rel


def jbytes(obj):
    return json.dumps(obj, ensure_ascii=False, separators=(",", ":")).encode("utf-8")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("pdf", nargs="?", default=str(ROOT / "source" / "notebook.pdf"))
    ap.add_argument("--jobs", type=int, default=max(1, (os.cpu_count() or 2) - 1))
    args = ap.parse_args()
    src = str(Path(args.pdf).resolve())
    t0 = time.time()

    src_hash = sha(Path(src).read_bytes(), 24)
    doc = pymupdf.open(src)
    n = doc.page_count
    print(f"{n} pages in {src}")

    metas = [None] * n
    cached = 0
    with ProcessPoolExecutor(args.jobs, initializer=_init, initargs=(src,)) as ex:
        for done, (i, meta, hit) in enumerate(ex.map(page_job, range(n), chunksize=2), 1):
            metas[i], cached = meta, cached + hit
            if done % 25 == 0 or done == n:
                print(f"  pages {done}/{n} ({cached} unchanged)", flush=True)

    labels = page_labels(doc)
    toc = clean_toc(doc)
    chapters = chapter_ranges(toc, n)
    fallback = broken_link_targets(doc, toc, labels)
    pdf_dir, pdf_items = build_pdfs(src, src_hash, toc, chapters)

    if OUT.exists():
        shutil.rmtree(OUT)
    OUT.mkdir()

    page_dims = {(round(p.rect.width), round(p.rect.height)) for p in doc}
    w, h = (round(doc[0].rect.width), round(doc[0].rect.height))
    sizes = None if len(page_dims) == 1 else [[round(p.rect.width), round(p.rect.height)] for p in doc]

    chunks, texts = [], []
    for c in range(0, n, CHUNK):
        entries = []
        for i in range(c, min(c + CHUNK, n)):
            m = metas[i]
            for name in m["files"].values():
                dst = OUT / "p" / name
                if not dst.exists():
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(CACHE / "pages" / m["key"] / name, dst)
            f = m["files"]
            entries.append({
                "ph": m["ph"],
                "a": [f"p/{f[s + '.avif']}" for s in "trz"],
                "w": [f"p/{f[s + '.webp']}" for s in "trz"],
                "l": page_links(doc[i], fallback),
            })
        chunks.append(put("d/m-{h}.json", jbytes(entries)))
        texts.append(put("d/t-{h}.json", jbytes([page_text(doc[i]) for i in range(c, min(c + CHUNK, n))])))

    toc_url = put("d/toc-{h}.json", jbytes(toc))

    pdfs = []
    for it in pdf_items:
        data = (pdf_dir / it["file"]).read_bytes()
        name = f'{CONFIG["download_name"]}{it["slug"]}.pdf'
        url = put(f"dl/{{h}}/{name}", data)
        pdfs.append({"title": it["title"], "url": url, "name": name, "bytes": len(data),
                     "pages": it["pages"], "first": it.get("first")})

    probe = io.BytesIO()
    Image.new("RGB", (1, 1), "white").save(probe, "AVIF", quality=50)

    meta = {
        "title": CONFIG["title"], "n": n, "w": w, "h": h, "sizes": sizes, "labels": labels,
        "chunk": CHUNK, "m": chunks, "t": texts, "toc": toc_url, "pdfs": pdfs,
        "avifProbe": "data:image/avif;base64," + base64.b64encode(probe.getvalue()).decode(),
    }

    first = metas[0]["files"]
    first_html = (
        f'<picture><source type="image/avif" srcset="p/{first["r.avif"]}">'
        f'<img src="p/{first["r.webp"]}" alt="" width="{w}" height="{h}" fetchpriority="high" data-s="1"></picture>'
    )
    preloads = (
        f'<link rel="preload" as="image" type="image/avif" href="p/{first["r.avif"]}" fetchpriority="high">\n'
        f'<link rel="preload" as="fetch" type="application/json" href="{chunks[0]}" crossorigin>'
    )
    css = (READER / "app.css").read_text("utf-8")
    js = (READER / "app.js").read_text("utf-8")
    html = (READER / "index.html").read_text("utf-8")
    meta_json = json.dumps(meta, ensure_ascii=False, separators=(",", ":")).replace("</", "<\\/")
    for k, v in {"TITLE": CONFIG["title"], "CSS": css, "JS": js, "META": meta_json, "PRELOADS": preloads,
                 "FIRST": first_html, "FIRST_LABEL": labels[0], "LAST_LABEL": labels[-1],
                 "PH0": metas[0]["ph"], "W": str(w), "H": str(h)}.items():
        html = html.replace("{{" + k + "}}", v)
    (OUT / "index.html").write_text(html, "utf-8")

    version = sha(html.encode(), 12)
    (OUT / "sw.js").write_text((READER / "sw.js").read_text("utf-8").replace("{{VERSION}}", version), "utf-8")
    (OUT / "manifest.webmanifest").write_text(json.dumps({
        "name": CONFIG["title"], "short_name": "3004A notebook", "start_url": "./", "scope": "./",
        "display": "standalone", "background_color": "#f4f4f5", "theme_color": "#f4f4f5",
    }, ensure_ascii=False), "utf-8")

    total = sum(p.stat().st_size for p in OUT.rglob("*") if p.is_file())
    nfiles = sum(1 for p in OUT.rglob("*") if p.is_file())
    print(f"built {nfiles} files, {total / 1e6:.1f} MB in {time.time() - t0:.0f}s → {OUT}")
    for p in pdfs:
        print(f"  {p['bytes'] / 1e6:6.1f} MB  {p['name']}")


if __name__ == "__main__":
    main()
