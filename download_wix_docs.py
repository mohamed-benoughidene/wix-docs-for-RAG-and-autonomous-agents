#!/usr/bin/env python3
import concurrent.futures
import json
import re
import time
from pathlib import Path
from urllib.parse import urlparse
from urllib.request import Request, urlopen

LLMS_TXT_URL = "https://dev.wix.com/docs/llms.txt"
BASE_DIR = Path("wix-docs")
MAX_WORKERS = 8
REQUEST_DELAY = 0.15

USER_AGENT = "Mozilla/5.0 (compatible; wix-docs-downloader/1.0)"

MD_LINK_RE = re.compile(r"\((https://dev\.wix\.com/docs/[^\s)]+\.md)\)")

def fetch_text(url: str, timeout: int = 30) -> str:
    req = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/plain, text/markdown;q=0.9, */*;q=0.8"})
    with urlopen(req, timeout=timeout) as resp:
        charset = resp.headers.get_content_charset() or "utf-8"
        return resp.read().decode(charset, errors="replace")

def fetch_bytes(url: str, timeout: int = 30) -> bytes:
    req = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "text/plain, text/markdown;q=0.9, */*;q=0.8"})
    with urlopen(req, timeout=timeout) as resp:
        return resp.read()

def extract_md_links(llms_text: str) -> list[str]:
    links = set(MD_LINK_RE.findall(llms_text))
    links.add("https://dev.wix.com/docs/llms.txt")
    return sorted(links)

def local_path_for_url(url: str) -> Path:
    parsed = urlparse(url)
    rel = parsed.path.lstrip("/")
    return BASE_DIR / rel

def download_one(url: str) -> dict:
    time.sleep(REQUEST_DELAY)
    out_path = local_path_for_url(url)
    out_path.parent.mkdir(parents=True, exist_ok=True)

    try:
        data = fetch_bytes(url)
        out_path.write_bytes(data)
        return {
            "url": url,
            "path": str(out_path),
            "status": "ok",
            "bytes": len(data),
        }
    except Exception as e:
        return {
            "url": url,
            "path": str(out_path),
            "status": "error",
            "error": str(e),
        }

def main():
    BASE_DIR.mkdir(parents=True, exist_ok=True)

    print(f"Fetching {LLMS_TXT_URL}")
    llms_text = fetch_text(LLMS_TXT_URL)

    llms_local = BASE_DIR / "docs" / "llms.txt"
    llms_local.parent.mkdir(parents=True, exist_ok=True)
    llms_local.write_text(llms_text, encoding="utf-8")

    links = extract_md_links(llms_text)
    md_links = [u for u in links if u.endswith(".md")]

    print(f"Found {len(md_links)} markdown files")

    results = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=MAX_WORKERS) as executor:
        futures = {executor.submit(download_one, url): url for url in md_links}
        for future in concurrent.futures.as_completed(futures):
            result = future.result()
            results.append(result)
            if result["status"] == "ok":
                print(f"OK    {result['url']}")
            else:
                print(f"FAIL  {result['url']} -> {result['error']}")

    ok = [r for r in results if r["status"] == "ok"]
    errors = [r for r in results if r["status"] == "error"]

    manifest = {
        "source": LLMS_TXT_URL,
        "downloaded_at_epoch": int(time.time()),
        "total_found": len(md_links),
        "downloaded_ok": len(ok),
        "failed": len(errors),
        "files": sorted(results, key=lambda x: x["url"]),
    }

    manifest_path = BASE_DIR / "manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8")

    print()
    print(f"Saved under: {BASE_DIR.resolve()}")
    print(f"Success: {len(ok)}")
    print(f"Failed:  {len(errors)}")
    print(f"Manifest: {manifest_path}")

if __name__ == "__main__":
    main()