"""The read-only SFARI review page, driven in a browser that can reach no network (the S1 trial's run).

Copies the built page (``dist/review/review.html``, from ``npx vite build --config vite.review.config.ts``)
and the fictional files (``tests/fixtures/review/``) into a new folder outside the checkout, opens the
page from that folder in headless Edge (a new profile, every host name unresolvable, a dead proxy), and
does what a reviewer would do, as ``capture.py`` drives the app:

- opens the main file and reads what the page says of the scenario it was saved on, of the blank
  function, of the missing evidence and of the index (the numbers against ``review_ref.json``);
- shows Existing Conditions and the alternative in turn, twice;
- reaches the blank function with the keyboard alone;
- opens the three other evidence records, the files a reader refuses and the files it takes with changes
  (a refused file leaves the review on screen as it was);
- opens a large file with many photos, and one over the size limit;
- times opening (a new browser each time, then again in the same one) and a change of scenario.

It also reads what a screen reader is given (the browser's accessibility tree: every button, photo and
table named, the headings, the explanation of the blank), measures every text's contrast, and checks that
the page does not scroll sideways at 320 px. With ``--tool-file`` it opens a file the published web tool
saved and holds the page's index to what the tool showed (``--tool-says``).

It records every request the page made (the page itself, read from disk, is the only one expected), what
the browser kept for the page (nothing), the files' digests before and after (the same), and that the
page's content security policy refuses a request made on purpose at the end. Writes ``probe.json``, the
texts read and screenshots into ``--out`` (default ``dist/review-evidence``, ignored by git).

    .venv\\Scripts\\python apps/staf-web/parity/review_probe.py [--out DIR] [--samples 5] [--large-mb 25]
        [--browser PROGRAM] [--tool-file FILE --tool-says FILE]
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import ctypes
import hashlib
import io
import json
import math
import platform
import random
import shutil
import statistics
import subprocess
import tempfile
import time
import urllib.request
from pathlib import Path

import websockets

EDGE = r"C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
PORT = 9347
HERE = Path(__file__).resolve().parents[1]
PAGE = HERE / "dist" / "review" / "review.html"
FIXTURES = HERE / "tests" / "fixtures" / "review"
MAIN = "cedar-run-reach-04.json"
VARIANTS = ["cedar-run-reach-04-no-wetland.json", "cedar-run-reach-04-strips.json",
            "cedar-run-reach-04-entrenchment-only.json"]
FC = "floodplain-connectivity"
LIMIT_MB = 50

STATE_JS = "JSON.stringify(window.stafReview())"
TEXT_JS = "((sel) => { const e = document.querySelector(sel); return e ? e.innerText : null; })"
FOCUS_JS = """(() => {
  const a = document.activeElement;
  if (!a || a === document.body) return 'body';
  const d = a.dataset || {};
  const what = a.id ? '#' + a.id : a.tagName.toLowerCase();
  const which = d.scenario !== undefined ? ' scenario=' + d.scenario : d.function !== undefined ? ' function=' + d.function : '';
  return what + which;
})()"""
KEPT_JS = """(async () => {
  const out = { cookie: document.cookie.length, local: null, session: null, databases: null, caches: null };
  try { out.local = localStorage.length; } catch (e) { out.local = 'not available'; }
  try { out.session = sessionStorage.length; } catch (e) { out.session = 'not available'; }
  try { out.databases = (await indexedDB.databases()).length; } catch (e) { out.databases = 'not available'; }
  try { out.caches = (await caches.keys()).length; } catch (e) { out.caches = 'not available'; }
  try { out.workers = (await navigator.serviceWorker.getRegistrations()).length; } catch (e) { out.workers = 'not available'; }
  return JSON.stringify(out);
})()"""
# every piece of text on the page against what is behind it (WCAG's contrast ratio: 4.5 to 1, or 3 to 1
# for large text), a text's own and its ancestors' opacity counted
CONTRAST_JS = """(() => {
  const parse = (c) => { const m = c.match(/rgba?\\(([^)]+)\\)/); if (!m) return null;
    const p = m[1].split(',').map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }; };
  const lum = (c) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b); };
  const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a),
    b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const behind = (el) => { let bg = { r: 255, g: 255, b: 255, a: 1 }; const chain = [];
    for (let e = el; e; e = e.parentElement) chain.push(e);
    for (const e of chain.reverse()) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c.a > 0) bg = over(c, bg); }
    return bg; };
  const opacity = (el) => { let o = 1; for (let e = el; e; e = e.parentElement) o *= parseFloat(getComputedStyle(e).opacity); return o; };
  const below = []; let worst = 99; let n = 0; const seen = new Set();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const t = walker.currentNode; if (!t.nodeValue.trim()) continue;
    const el = t.parentElement; if (!el || seen.has(el)) continue; seen.add(el);
    if (el.closest('.rv-hidden, .rv-skip, script, style, [hidden]')) continue;
    const cs = getComputedStyle(el); if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    const box = el.getBoundingClientRect(); if (!box.width || !box.height) continue;
    const fg0 = parse(cs.color); if (!fg0) continue;
    const bg = behind(el); const fg = over({ r: fg0.r, g: fg0.g, b: fg0.b, a: fg0.a * opacity(el) }, bg);
    const a = lum(fg), b = lum(bg); const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const size = parseFloat(cs.fontSize); const need = size >= 24 || (parseInt(cs.fontWeight, 10) >= 700 && size >= 18.66) ? 3 : 4.5;
    n += 1; if (ratio < worst) worst = ratio;
    if (ratio < need) below.push([String(el.className || el.tagName), t.nodeValue.trim().slice(0, 30), Math.round(ratio * 100) / 100, need]);
  }
  return JSON.stringify({ texts: n, worst: Math.round(worst * 100) / 100, below: below.slice(0, 12), belowCount: below.length });
})()"""
# asked on purpose, once the page's own requests are counted: the policy must refuse both
POLICY_JS = """(async () => {
  const seen = [];
  document.addEventListener('securitypolicyviolation', (e) => seen.push([e.effectiveDirective, e.blockedURI]));
  let asked;
  try { await fetch('https://example.invalid/probe'); asked = 'sent'; } catch (e) { asked = 'refused'; }
  const img = new Image();
  img.src = 'https://example.invalid/probe.png';
  document.body.appendChild(img);
  await new Promise((r) => setTimeout(r, 400));
  img.remove();
  return JSON.stringify({ asked, seen });
})()"""


def sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


class Cdp:
    """One page of the browser over the DevTools protocol; every event it sends is kept."""

    def __init__(self, ws):
        self.ws = ws
        self.n = 0
        self.events: list = []

    async def call(self, method: str, **params):
        self.n += 1
        mid = self.n
        await self.ws.send(json.dumps({"id": mid, "method": method, "params": params}))
        while True:
            msg = json.loads(await self.ws.recv())
            if msg.get("id") == mid:
                if "error" in msg:
                    raise RuntimeError(f"{method}: {msg['error']}")
                return msg.get("result", {})
            if "method" in msg:
                self.events.append(msg)

    async def js(self, expr: str):
        r = await self.call("Runtime.evaluate", expression=expr, returnByValue=True, awaitPromise=True)
        if r.get("exceptionDetails"):
            raise RuntimeError(f"page script failed: {r['exceptionDetails'].get('text')} {r['exceptionDetails'].get('exception', {}).get('description', '')}")
        return (r.get("result") or {}).get("value")

    async def text(self, selector: str):
        return await self.js(f"{TEXT_JS}({json.dumps(selector)})")

    async def state(self) -> dict:
        return json.loads(await self.js(STATE_JS))

    def requests(self) -> list:
        return [(e["params"].get("type", ""), e["params"]["request"]["url"]) for e in self.events
                if e["method"] == "Network.requestWillBeSent"]

    def errors(self) -> list:
        out = []
        for e in self.events:
            p = e["params"]
            if e["method"] == "Log.entryAdded" and p["entry"].get("level") in ("error", "warning"):
                out.append(f"{p['entry'].get('source')}: {p['entry'].get('text')}")
            elif e["method"] == "Runtime.exceptionThrown":
                out.append("exception: " + str(p["exceptionDetails"].get("exception", {}).get("description", p["exceptionDetails"].get("text"))))
            elif e["method"] == "Runtime.consoleAPICalled" and p.get("type") in ("error", "warning"):
                out.append("console: " + " ".join(str(a.get("value", a.get("description", ""))) for a in p.get("args", [])))
        return out


class Browser:
    """Headless Edge with a new profile and no way out to a network."""

    def __init__(self, executable: str = EDGE, width: int = 1440, height: int = 1000):
        self.executable = executable
        self.size = (width, height)

    async def __aenter__(self) -> Cdp:
        self.profile = Path(tempfile.mkdtemp(prefix="staf-review-profile-"))
        self.proc = subprocess.Popen([
            self.executable, "--headless=new", f"--remote-debugging-port={PORT}", f"--user-data-dir={self.profile}",
            f"--window-size={self.size[0]},{self.size[1]}", "--no-first-run", "--no-default-browser-check",
            "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--disable-sync",
            "--disable-default-apps", "--enable-precise-memory-info",
            # no host name resolves and the proxy is a closed port: nothing can leave this browser
            "--host-resolver-rules=MAP * ~NOTFOUND", "--proxy-server=127.0.0.1:9",
            "about:blank"])
        pages = []
        for _ in range(150):
            try:
                pages = [t for t in json.loads(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json").read())
                         if t.get("type") == "page"]
                if pages:
                    break
            except OSError:
                pass
            time.sleep(0.1)
        if not pages:
            raise RuntimeError("the browser did not start")
        self.version = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/version").read())
        self.conn = websockets.connect(pages[0]["webSocketDebuggerUrl"], max_size=1 << 28)
        ws = await self.conn.__aenter__()
        cdp = Cdp(ws)
        cdp.browser = self.version.get("Browser", "")
        await cdp.call("Emulation.setDeviceMetricsOverride", width=self.size[0], height=self.size[1], deviceScaleFactor=1, mobile=False)
        for domain in ("Page", "Runtime", "Network", "Log", "DOM", "Performance"):
            await cdp.call(f"{domain}.enable")
        await cdp.call("Emulation.setFocusEmulationEnabled", enabled=True)
        return cdp

    async def __aexit__(self, *exc):
        try:
            await self.conn.__aexit__(*exc)
        finally:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
            # the browser's last processes let go of the profile a moment after it ends
            for _ in range(20):
                shutil.rmtree(self.profile, ignore_errors=True)
                if not self.profile.exists():
                    break
                time.sleep(0.25)


async def load(cdp: Cdp, page: Path) -> dict:
    """The page opened from disk; its load times."""
    await cdp.call("Page.navigate", url=page.as_uri())
    end = time.monotonic() + 30
    while time.monotonic() < end:
        if await cdp.js("document.readyState === 'complete' && typeof window.stafReview === 'function'"):
            nav = await cdp.js("JSON.stringify((n => n ? { domContentLoadedMs: n.domContentLoadedEventEnd, loadMs: n.loadEventEnd } : null)(performance.getEntriesByType('navigation')[0]))")
            return json.loads(nav) or {}
        await asyncio.sleep(0.05)
    raise RuntimeError("the page did not start: " + "; ".join(cdp.errors()))


async def open_file(cdp: Cdp, path: Path, digest: bool = True) -> dict:
    """A file picked through the page's one input, as a person picks it; the page's state once it has
    opened or refused it (and, for an opened file, taken its digest)."""
    before = (await cdp.state())["attempts"]
    doc = await cdp.call("DOM.getDocument", depth=0)
    node = await cdp.call("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector="#rv-file")
    await cdp.call("DOM.setFileInputFiles", files=[str(path)], nodeId=node["nodeId"])
    end = time.monotonic() + 300
    while time.monotonic() < end:
        st = await cdp.state()
        if st["attempts"] > before and (st["refused"] or not digest or st["digest"]):
            return st
        await asyncio.sleep(0.03)
    raise RuntimeError(f"{path.name}: the page did not answer")


async def click(cdp: Cdp, selector: str) -> None:
    if not await cdp.js(f"(() => {{ const e = document.querySelector({json.dumps(selector)}); if (!e) return false; e.click(); return true; }})()"):
        raise RuntimeError(f"nothing to click at {selector}")


async def press(cdp: Cdp, key: str, code: str, vk: int, text: str | None = None) -> None:
    common = {"key": key, "code": code, "windowsVirtualKeyCode": vk, "nativeVirtualKeyCode": vk}
    if text is None:
        await cdp.call("Input.dispatchKeyEvent", type="rawKeyDown", **common)
    else:
        await cdp.call("Input.dispatchKeyEvent", type="keyDown", text=text, **common)
    await cdp.call("Input.dispatchKeyEvent", type="keyUp", **common)


async def shot(cdp: Cdp, path: Path) -> None:
    metrics = await cdp.call("Page.getLayoutMetrics")
    size = metrics.get("cssContentSize") or metrics["contentSize"]
    got = await cdp.call("Page.captureScreenshot", format="png", captureBeyondViewport=True,
                         clip={"x": 0, "y": 0, "width": size["width"], "height": min(size["height"], 6000), "scale": 1})
    path.write_bytes(base64.b64decode(got["data"]))


async def heap_mb(cdp: Cdp) -> float:
    await cdp.call("HeapProfiler.collectGarbage")
    metrics = (await cdp.call("Performance.getMetrics"))["metrics"]
    used = next(m["value"] for m in metrics if m["name"] == "JSHeapUsedSize")
    return round(used / 1e6, 1)


def large_file(dst: Path, megabytes: int) -> dict:
    """The main file with field-size photos added to Existing Conditions until it is ``megabytes`` large
    (six a metric at most, as the worksheet allows)."""
    from PIL import Image
    rnd = random.Random(7)
    small = Image.frombytes("RGB", (128, 96), rnd.randbytes(128 * 96 * 3))
    buf = io.BytesIO()
    small.resize((1024, 768), Image.BICUBIC).save(buf, format="JPEG", quality=82)
    uri = "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")
    raw = json.loads((FIXTURES / MAIN).read_text(encoding="utf-8"))
    ms = raw["scenarios"]["items"][0]["state"]["metric_scores"]
    need = math.ceil(megabytes * 1024 * 1024 / len(uri))
    n = 0
    for rec in ms.values():
        rec["photos"] = []
        while n < need and len(rec["photos"]) < 6:
            n += 1
            rec["photos"].append({"id": f"p{n}", "uri": uri})
    dst.write_text(json.dumps(raw, ensure_ascii=False, separators=(",", ":")), encoding="utf-8", newline="\n")
    return {"photos": n, "photoBytes": len(buf.getvalue()), "bytes": dst.stat().st_size}


def spread(values: list) -> dict:
    return {"n": len(values), "medianMs": round(statistics.median(values), 1), "slowestMs": round(max(values), 1),
            "fastestMs": round(min(values), 1), "all": [round(v, 1) for v in values]}


async def run(out: Path, samples: int, large_mb: int, executable: str = EDGE, tool_file: str = "", tool_says: str = "") -> dict:
    if not PAGE.exists():
        raise SystemExit(f"{PAGE} is not built: npx vite build --config vite.review.config.ts")
    out.mkdir(parents=True, exist_ok=True)
    (out / "text").mkdir(exist_ok=True)
    (out / "shots").mkdir(exist_ok=True)
    ref = json.loads((FIXTURES / "review_ref.json").read_text(encoding="utf-8"))

    # a new folder outside the checkout: the page and copies of the files, nothing else
    folder = Path(tempfile.mkdtemp(prefix="staf-review-run-"))
    page = folder / "review.html"
    shutil.copyfile(PAGE, page)
    files = {}
    for name in [MAIN, *VARIANTS, "sfari-document-example.json"]:
        shutil.copyfile(FIXTURES / name, folder / name)
        files[name] = folder / name
    problems = {}
    for p in ref["problems"]:
        path = folder / f"problem-{p['name']}.json"
        path.write_bytes(p["text"].encode("utf-8"))
        problems[p["name"]] = path
    (folder / "problem-not-utf8.json").write_bytes(b"\xff\xfe{")
    problems["not-utf8"] = folder / "problem-not-utf8.json"
    large = folder / "large-with-photos.json"
    large_info = large_file(large, large_mb)
    over = folder / "over-the-limit.json"
    with over.open("wb") as f:
        f.write(b" " * (LIMIT_MB * 1024 * 1024 + 1024))
    saved_by_tool = None
    if tool_file:
        # a file the published web tool saved (never one of the repository's): a copy is opened
        saved_by_tool = folder / "saved-by-the-web-tool.json"
        shutil.copyfile(tool_file, saved_by_tool)
    listing_before = sorted(p.name for p in folder.iterdir())
    digests_before = dict((p.name, sha256(p)) for p in folder.iterdir())
    originals_before = dict((p.name, sha256(p)) for p in FIXTURES.iterdir())

    result: dict = {
        "page": {"built": str(PAGE.relative_to(HERE)), "sha256": sha256(PAGE), "bytes": PAGE.stat().st_size, "openedFrom": str(folder)},
        "device": {"os": platform.platform(), "machine": platform.machine(), "elevated": bool(ctypes.windll.shell32.IsUserAnAdmin()),
                   "network": "host names do not resolve and the proxy is a closed port"},
        "checks": [], "timings": {}, "texts": {},
    }
    checks = result["checks"]

    def check(cid: str, what: str, ok: bool, detail: str = "") -> None:
        checks.append({"check": cid, "what": what, "passed": bool(ok), "detail": detail})
        print(("pass  " if ok else "FAIL  ") + f"{cid}  {what}" + (f"  [{detail}]" if detail and not ok else ""))

    def keep(name: str, text) -> str:
        text = text or ""
        (out / "text" / f"{name}.txt").write_text(text, encoding="utf-8", newline="\n")
        result["texts"][name] = text
        return text

    main_ref = ref["files"][MAIN]
    by_id = dict((s["id"], s) for s in main_ref["scenarios"])

    # ---------------------------------------------------------------- opening, cold: a new browser each time
    cold = []
    for i in range(3):
        async with Browser(executable) as cdp:
            nav = await load(cdp, page)
            st = await open_file(cdp, files[MAIN])
            cold.append({"pageLoadMs": nav.get("loadMs"), **st["timings"]})
    result["timings"]["openColdMs"] = spread([c["totalMs"] for c in cold])
    result["timings"]["pageLoadColdMs"] = spread([c["pageLoadMs"] for c in cold])

    async with Browser(executable) as cdp:
        result["device"]["browser"] = cdp.browser
        result["device"]["executable"] = Path(executable).name
        nav = await load(cdp, page)
        policy = await cdp.js("document.querySelector('meta[http-equiv=\"Content-Security-Policy\"]').content")
        result["page"]["policy"] = policy
        started = await cdp.state()
        result["page"]["build"] = started["build"]

        # ------------------------------------------------------------ S04: the file opens, the right study shows
        st = await open_file(cdp, files[MAIN])
        result["timings"]["firstOpen"] = st["timings"]
        check("S04", "the main file opens", st["ready"] and st["refused"] is None and st["file"]["name"] == MAIN)
        check("S04", "the file's digest is the file's", st["digest"] == main_ref["sha256"], f"{st['digest']} vs {main_ref['sha256']}")
        head = keep("main-head", await cdp.text(".rv-head"))
        check("S04", "the reach and its facts show", "Cedar Run (Reach 04)" in head and "1200 ft" in head and "18.40 km2" in head)
        check("S04", "the page says it is read only", "Read only" in (await cdp.text(".rv-top") or ""))
        check("S04", "no map and nothing to type into",
              await cdp.js("document.querySelectorAll('.leaflet-container, canvas, iframe').length === 0 && document.querySelectorAll('input, select, textarea').length === 1"))
        await shot(cdp, out / "shots" / "01-opened-on-the-saved-scenario.png")

        # ------------------------------------------------------------ S05: the saved scenario and the baseline
        check("S05", "it opens on the scenario the file was saved on", st["scenario"] == "s2" and st["shownWhenSaved"] == "s2")
        check("S05", "it says which scenario is shown and which is the baseline",
              "Reconnected reach is shown. It is the scenario the file was saved on. Existing Conditions is the baseline." in head)
        keep("scenarios", await cdp.text(".rv-scenarios"))
        eci = {}
        for step, sid in enumerate(["existing", "s2", "existing", "s2", "existing"]):
            await click(cdp, f'[data-scenario="{sid}"]')
            shown = (await cdp.text(".rv-eci") or "").strip()
            raw_line = await cdp.text(".rv-index") or ""
            want = by_id[sid]["scored"]
            eci[sid] = shown
            check("S05", f"switch {step + 1}: {by_id[sid]['name']} shows its own index",
                  shown == format(want["ecosystemConditionIndex"], ".2f") and f"Unrounded {want['ecosystemConditionIndexRaw']:.6f}." in raw_line,
                  f"{shown} / {want['ecosystemConditionIndexRaw']:.6f}")
        st = await cdp.state()
        check("S05", "showing another scenario leaves the saved one as it was", st["shownWhenSaved"] == "s2" and st["scenario"] == "existing")
        which = await cdp.text(".rv-which") or ""
        check("S05", "the baseline is labeled when it is shown", which == "Existing Conditions is shown. It is the baseline. The file was saved on Reconnected reach.", which)

        # ------------------------------------------------------------ S06: blank, zero, Not Applicable, a differing score
        await click(cdp, f'[data-function="{FC}"]')
        fc = keep("existing-floodplain-connectivity", await cdp.text(".rv-function"))
        index = keep("existing-index", await cdp.text(".rv-index"))
        check("S06", "the blank function reads as blank", "No score entered" in fc and "This function is blank." in fc
              and "SFARI counts a function with no score as zero in the index. Nobody entered a zero." in fc)
        check("S06", "the index says how the blank counts", "19 of 20 functions have a score." in index and "One function is blank." in index
              and "Each blank function counts as zero in the index, against the full maximum. Nobody entered those zeros." in index)
        check("S06", "the function list marks it without color alone",
              "no score" in (await cdp.text(f'[data-function="{FC}"]') or ""))
        await shot(cdp, out / "shots" / "02-existing-blank-function.png")
        await click(cdp, '[data-function="sediment-continuity"]')
        zero = keep("existing-sediment-continuity", await cdp.text(".rv-function"))
        check("S06", "the entered zero reads as a score", "0 of 15" in zero and "The assessor entered 0. It is a score, not a blank." in zero and "No score entered" not in zero)
        await click(cdp, '[data-function="channel-evolution"]')
        ce = keep("existing-channel-evolution", await cdp.text(".rv-function"))
        check("S06", "a score that differs from its suggestion shows both, with the note", "6 of 15" in ce and "Suggested from the rated metrics" in ce
              and "\n10\n" in ce.replace("\t", "\n") and "Recent incision upstream of the crossing outweighs the bank condition." in ce)
        check("S06", "the Not Applicable metric is told apart from an unrated one", "Not Applicable" in ce and "left out of the suggested score" in ce and "Not rated" in fc)
        s = by_id["existing"]["scored"]
        rows = await cdp.js("JSON.stringify([...document.querySelectorAll('.rv-index .rv-numbers')[0].querySelectorAll('tbody tr')].map(r => [...r.children].map(c => c.innerText.trim())))")
        want_rows = [[k.capitalize(), format(s["subIndices"][k], ".2f"), format(s["subIndicesRaw"][k], ".6f"),
                      f"{s['outcomes'][k]['weighted']:g} of {s['outcomes'][k]['max']:g}"] for k in ("physical", "chemical", "biological")]
        check("S09", "the sub-indices on the page are the reference's", json.loads(rows) == want_rows, f"{rows} vs {want_rows}")

        # ------------------------------------------------------------ S05 again: photos and evidence keep their owners
        await click(cdp, f'[data-function="{FC}"]')
        photos_existing = await cdp.js("document.querySelectorAll('.rv-metrics img').length")
        await click(cdp, '[data-scenario="s2"]')
        alt = keep("alternative-floodplain-connectivity", await cdp.text(".rv-function"))
        photos_alt = await cdp.js("document.querySelectorAll('.rv-metrics img').length")
        check("S05", "photos stay with the scenario that holds them", photos_existing == 2 and photos_alt == 0
              and "No photo in Reconnected reach. Existing Conditions holds 2 for this metric. A copied scenario starts without photos." in alt)
        owners = keep("owners", await cdp.text(".rv-owners"))
        check("S05", "the page says what belongs to the scenario and what to the reach",
              "Existing Conditions holds 3 and Reconnected reach holds none." in owners and "The desktop evidence belongs to the reach (22 records in this file)" in owners)
        check("S05", "the alternative has its own score for the same function", "12 of 15" in alt and "Berm removed along 600 ft of the left bank." in alt)
        await shot(cdp, out / "shots" / "03-alternative-same-function.png")
        keep("comparison", await cdp.text(".rv-compare"))
        cells = json.loads(await cdp.js("JSON.stringify([...document.querySelectorAll('.rv-compare tbody tr')].map(r => [...r.children].map(c => c.innerText.trim())))"))
        want_cells = [[r["label"], r["values"][0] or "blank", r["values"][1] or "blank", r["deltaText"][0]] for r in main_ref["comparison"]["rows"]]
        got_cells = [c for c in cells if len(c) == 4]
        check("S09", "the scenarios side by side are the tool's comparison, row for row", got_cells == want_cells and got_cells[0] == ["ECI", "0.52", "0.61", "+0.09"],
              str(got_cells[:2]))
        footer = keep("footer", await cdp.text(".rv-foot"))
        check("S04", "the page names what it was built from", started["build"]["commit"][:12] in footer and main_ref["sha256"] in footer
              and started["build"]["files"] >= 19 and "A SFARI file does not record the method it was scored with." in footer)

        # ------------------------------------------------------------ the keyboard alone
        await load(cdp, page)
        await open_file(cdp, files[MAIN])
        trail = [await cdp.js(FOCUS_JS)]
        await press(cdp, "Tab", "Tab", 9)
        trail.append(await cdp.js(FOCUS_JS))
        await press(cdp, "Enter", "Enter", 13, "\r")              # Existing Conditions
        trail.append(await cdp.js(FOCUS_JS))
        for _ in range(2):
            await press(cdp, "Tab", "Tab", 9)
            trail.append(await cdp.js(FOCUS_JS))
        for _ in range(6):
            await press(cdp, "ArrowDown", "ArrowDown", 40)
        trail.append(await cdp.js(FOCUS_JS))
        await press(cdp, "Enter", "Enter", 13, "\r")
        trail.append(await cdp.js(FOCUS_JS))
        st = await cdp.state()
        keyed = await cdp.text(".rv-function") or ""
        result["keyboard"] = {"focusTrail": trail, "liveLine": await cdp.text("#rv-status")}
        check("S04", "the blank function and its explanation are reached with the keyboard alone",
              st["scenario"] == "existing" and st["function"] == FC and "This function is blank." in keyed and trail[-1] == f"button function={FC}",
              " > ".join(str(t) for t in trail))
        check("S04", "the view's change is announced", result["keyboard"]["liveLine"] == "Showing Floodplain connectivity in Existing Conditions.")

        # ------------------------------------------------------------ what a screen reader is given, contrast, a narrow screen
        await cdp.call("Accessibility.enable")
        nodes = [n for n in (await cdp.call("Accessibility.getFullAXTree"))["nodes"] if not n.get("ignored")]

        def ax(node, key):
            return (node.get(key) or {}).get("value")

        def named(role):
            return [(ax(n, "name") or "").strip() for n in nodes if ax(n, "role") == role]

        def level(node):
            return next((p["value"].get("value") for p in node.get("properties", []) if p["name"] == "level"), None)

        headings = [(level(n), (ax(n, "name") or "").strip()) for n in nodes if ax(n, "role") == "heading"]
        spoken = " | ".join((ax(n, "name") or "") for n in nodes if ax(n, "role") == "StaticText")
        buttons, images, tables, navs = named("button"), named("image"), named("table"), named("navigation")
        result["accessibility"] = {"buttons": len(buttons), "images": images, "tables": tables, "navigation": navs, "headings": headings,
                                   "main": len(named("main")), "nodes": len(nodes)}
        check("A11Y", "every button has a name", len(buttons) >= 23 and all(buttons), str([b for b in buttons if not b]))
        check("A11Y", "every photo has a description", len(images) == 2 and all("saved with Existing Conditions" in i for i in images), str(images))
        check("A11Y", "every table has a name", len(tables) == 5 and all(tables), str(tables))
        check("A11Y", "one top heading, and a heading for each part", [h for h in headings if h[0] == 1] == [(1, "Cedar Run (Reach 04)")]
              and len([h for h in headings if h[0] == 2]) >= 6, str(headings))
        check("A11Y", "the two lists are named, and the review is the page's main part",
              navs == ["Scenarios", "Functions of Existing Conditions"] and result["accessibility"]["main"] == 1, str(navs))
        check("A11Y", "the blank's explanation is in what a screen reader is given",
              "This function is blank." in spoken and "SFARI counts a function with no score as zero in the index." in spoken
              and "NWI did not answer. Inspect NWI + 3DEP hillshade for floodplain features." in spoken)
        check("A11Y", "the scenario and function shown are marked as such",
              await cdp.js(f"document.querySelector('[data-scenario=\"existing\"]').getAttribute('aria-pressed') === 'true' && "
                           f"document.querySelector('[data-scenario=\"s2\"]').getAttribute('aria-pressed') === 'false' && "
                           f"document.querySelector('[data-function=\"{FC}\"]').getAttribute('aria-current') === 'true' && "
                           f"document.querySelectorAll('[aria-current]').length === 1 && document.getElementById('rv-status').getAttribute('aria-live') === 'polite'"))
        contrast = json.loads(await cdp.js(CONTRAST_JS))
        result["accessibility"]["contrast"] = contrast
        check("A11Y", "every text has enough contrast with what is behind it", contrast["belowCount"] == 0 and contrast["texts"] > 200, str(contrast))
        await cdp.call("Emulation.setDeviceMetricsOverride", width=320, height=800, deviceScaleFactor=1, mobile=False)
        await asyncio.sleep(0.3)
        narrow = json.loads(await cdp.js("JSON.stringify({ page: document.documentElement.scrollWidth, window: window.innerWidth })"))
        result["accessibility"]["narrow"] = narrow
        check("A11Y", "at 320 px wide the page does not scroll sideways", narrow["page"] <= narrow["window"] + 1, str(narrow))
        await shot(cdp, out / "shots" / "06-narrow-320px.png")
        await cdp.call("Emulation.setDeviceMetricsOverride", width=1440, height=1000, deviceScaleFactor=1, mobile=False)

        # ------------------------------------------------------------ S07: the four evidence records
        wants = {
            MAIN: ["A record with no value.", "NWI did not answer. Inspect NWI + 3DEP hillshade for floodplain features."],
            VARIANTS[0]: ["A record with no value.", "Inspect NWI + 3DEP hillshade for floodplain features."],
            VARIANTS[1]: ["12.4 ac of NWI wetland within 150 m of the reach (13.9% of the strip), 1.85 ac of it riverine", "low", "none given"],
            VARIANTS[2]: ["entrenchment ratio 2.31 (reach median, 3DEP sections); NWI did not answer", "low", "none given"],
        }
        for name, want in wants.items():
            st = await open_file(cdp, files[name])
            await click(cdp, '[data-scenario="existing"]')
            await click(cdp, f'[data-function="{FC}"]')
            row = keep(f"evidence-{name[:-5]}", await cdp.js("document.querySelectorAll('.rv-metrics tbody tr')[3].innerText"))
            ok = all(w in row for w in want) and "not recorded in the file" in row
            if name == MAIN:
                ok = ok and "Confidence" not in row
            if name == VARIANTS[0]:
                ok = ok and "did not answer" not in row and "Confidence" not in row
            check("S07", f"{name}: the record reads as saved", ok and st["digest"] == ref["files"][name]["sha256"], row.replace("\n", " | ")[:300])
        st = await open_file(cdp, files[MAIN])
        await click(cdp, '[data-scenario="existing"]')
        await click(cdp, '[data-function="reach-inflow"]')
        inflow = keep("existing-reach-inflow", await cdp.text(".rv-function"))
        check("S07", "a listed desktop source with no record is not shown as evidence",
              "No record in the file." in inflow and "That is what the tool can look up. It is not an observation." in inflow)
        await click(cdp, f'[data-function="{FC}"]')
        field = await cdp.text(".rv-function") or ""
        check("S07", "a field metric with no record says so", "The method lists no desktop source for this metric. It is a field observation." in field)

        # ------------------------------------------------------------ S09: the published example
        st = await open_file(cdp, files["sfari-document-example.json"])
        doc_index = keep("document-example-index", await cdp.text(".rv-index"))
        d = ref["files"]["sfari-document-example.json"]["scenarios"][0]["scored"]
        check("S09", "the SFARI document's example gives its published numbers",
              (await cdp.text(".rv-eci") or "").strip() == "0.52" and all(x in doc_index for x in ("0.55", "0.70", "0.30"))
              and f"Unrounded {d['ecosystemConditionIndexRaw']:.6f}." in doc_index)

        # ------------------------------------------------------------ S08: refused files leave the view as it was
        st = await open_file(cdp, files[MAIN])
        await click(cdp, '[data-scenario="existing"]')
        await click(cdp, f'[data-function="{FC}"]')
        before_view = await cdp.text("#rv-main")
        refusals = {}
        for p in ref["problems"] + [{"name": "not-utf8", "refusal": "'utf-8' codec can't decode byte 0xff in position 0: invalid start byte"},
                                    {"name": "over-the-limit", "refusal": f"the file is larger than {LIMIT_MB} MB."}]:
            if p["refusal"] is None:
                continue
            path = over if p["name"] == "over-the-limit" else problems[p["name"]]
            st = await open_file(cdp, path)
            said = await cdp.text("#rv-alert") or ""
            refusals[p["name"]] = said
            same = await cdp.text("#rv-main") == before_view
            check("S08", f"{p['name']}: refused in the reader's words, the view kept",
                  st["refused"] == f"Could not load assessment: {p['refusal']}" and st["refused"] in said
                  and "The review below is still the file opened before." in said and same and st["file"]["name"] == MAIN, said.replace("\n", " "))
        result["refusals"] = refusals
        await shot(cdp, out / "shots" / "04-a-refused-file.png")

        # ------------------------------------------------------------ S08: files read with something left out
        flagged = {
            "duplicate-scenario": ["The reader did not take every scenario the file lists."],
            "unknown-active": ['The file names "s9" as the scenario it was saved on.'],
            "no-existing-item": ["The file has no entry for Existing Conditions."],
            "score-out-of-range": [],
            "score-as-text": [],
            "score-a-fraction": [],
            "unknown-ids": ["functions SFARI does not have", "metrics SFARI does not have"],
            "photo-not-embedded": ["a photo this page does not draw"],
            "photo-cut-short": ["a photo this page does not draw"],
            "no-delineation": ["The file holds no delineated reach."],
            "no-evidence": ["The file holds no desktop evidence records."],
            "nothing-scored": [],
            "saved-before-the-rule-change": ["The file was saved before 8 September 2026."],
            "before-the-shared-format": ["This file is in the form SFARI wrote before 5 October 2026.", "Not Applicable", "Until 8 September 2026"],
        }
        notices = {}
        for name, want in flagged.items():
            st = await open_file(cdp, problems[name])
            await click(cdp, '[data-scenario="existing"]')
            text = await cdp.text(".rv-notices") or ""
            notices[name] = text
            ok = st["refused"] is None and all(w in text for w in want)
            index = await cdp.text(".rv-index") or ""
            if name.startswith("score-"):
                await click(cdp, '[data-function="sediment-continuity"]')
                panel = await cdp.text(".rv-function") or ""
                ok = ok and "No index for this scenario." in index and "This entry is not a score." in panel and not await cdp.js("!!document.querySelector('.rv-eci')")
            if name == "nothing-scored":
                ok = ok and "No function has a score, so there is no index yet." in index
            if name.startswith("photo-"):
                await click(cdp, f'[data-function="{FC}"]')
                panel = await cdp.text(".rv-function") or ""
                ok = ok and "is not drawn." in panel and await cdp.js("document.querySelectorAll('.rv-metrics img').length") == 1
            check("S08", f"{name}: read, and what the reader changed is said", ok, text.replace("\n", " ")[:240])
        result["notices"] = notices
        keep("notices-before-the-shared-format", notices["before-the-shared-format"])
        await shot(cdp, out / "shots" / "05-an-older-file-with-notices.png")

        # ------------------------------------------------------------ a file the published web tool saved
        if saved_by_tool:
            import re
            says = json.loads(Path(tool_says).read_text(encoding="utf-8")) if tool_says else {}
            rail = says.get("rail", "")
            st = await open_file(cdp, saved_by_tool)
            head = await cdp.text(".rv-head") or ""
            index = keep("saved-by-the-web-tool-index", await cdp.text(".rv-index"))
            owners = await cdp.text(".rv-owners") or ""
            notices_text = await cdp.text(".rv-notices") or ""
            m = re.search(r"(\d\.\d\d) ECOSYSTEM CONDITION INDEX Physical (\d\.\d\d) Chemical (\d\.\d\d) Biological (\d\.\d\d)", rail)
            count = re.search(r"(\d+) / 20 functions scored", rail)
            rows = json.loads(await cdp.js("JSON.stringify([...(document.querySelectorAll('.rv-index .rv-numbers')[0] || document.createElement('table')).querySelectorAll('tbody tr')].map(r => [...r.children].map(c => c.innerText.trim())))"))
            shown_eci = (await cdp.text(".rv-eci") or "").strip()
            result["savedByTheWebTool"] = {"bytes": saved_by_tool.stat().st_size, "sha256": digests_before[saved_by_tool.name], "timings": st["timings"],
                                           "head": head, "notices": notices_text, "owners": owners, "toolRail": rail, "pageIndex": shown_eci,
                                           "pageSubIndices": [r[1] for r in rows], "function": says.get("blank")}
            check("TOOL", "a file the published web tool saved opens", st["refused"] is None and st["ready"] and st["digest"] == digests_before[saved_by_tool.name],
                  str(st["refused"]))
            check("TOOL", "the page shows the index the web tool showed", bool(m) and shown_eci == m.group(1) and [r[1] for r in rows] == [m.group(2), m.group(3), m.group(4)],
                  f"page {shown_eci} {[r[1] for r in rows]} tool {m.groups() if m else rail[:120]}")
            check("TOOL", "the page counts the scored functions as the web tool did",
                  bool(count) and f"{count.group(1)} of 20 functions have a score." in index, index[:160])
            check("TOOL", "its evidence records are read as the reach's", "The desktop evidence belongs to the reach (22 records in this file)" in owners, owners)
            check("TOOL", "the reader changed nothing in it", notices_text == "", notices_text[:200])
            await click(cdp, f'[data-function="{FC}"]')
            keep("saved-by-the-web-tool-floodplain-connectivity", await cdp.text(".rv-function"))
            await shot(cdp, out / "shots" / "07-a-file-the-web-tool-saved.png")

        # ------------------------------------------------------------ a large file
        st = await open_file(cdp, large)
        result["timings"]["largeFile"] = {**large_info, **st["timings"], "heapMb": await heap_mb(cdp)}
        check("S04", f"a {large_info['bytes'] / 1e6:.0f} MB file with {large_info['photos']} photos opens",
              st["refused"] is None and st["digest"] == digests_before[large.name], f"{st['timings']}")

        # ------------------------------------------------------------ timings, warm
        warm = []
        for _ in range(samples):
            nav = await load(cdp, page)
            st = await open_file(cdp, files[MAIN])
            warm.append({"pageLoadMs": nav.get("loadMs"), **st["timings"]})
        result["timings"]["openWarmMs"] = spread([w["totalMs"] for w in warm])
        result["timings"]["pageLoadWarmMs"] = spread([w["pageLoadMs"] for w in warm])
        result["timings"]["digestMs"] = spread([w["digestMs"] for w in warm])
        switches = json.loads(await cdp.js("""JSON.stringify((() => { const out = []; for (let i = 0; i < 20; i++) {
          const t = performance.now(); document.querySelector('[data-scenario="' + (i % 2 ? 's2' : 'existing') + '"]').click(); out.push(performance.now() - t); } return out; })())"""))
        result["timings"]["switchScenarioMs"] = spread(switches)
        moves = json.loads(await cdp.js("""JSON.stringify((() => { const ids = [...document.querySelectorAll('[data-function]')].map(e => e.dataset.function); const out = [];
          for (const id of ids) { const t = performance.now(); document.querySelector('[data-function="' + id + '"]').click(); out.push(performance.now() - t); } return out; })())"""))
        result["timings"]["switchFunctionMs"] = spread(moves)
        result["timings"]["heapMainFileMb"] = await heap_mb(cdp)

        # ------------------------------------------------------------ S04: nothing asked, nothing kept, nothing changed
        asked = cdp.requests()
        other = sorted(set(url for kind, url in asked if not (url == page.as_uri() or url.startswith("data:"))))
        result["requests"] = {"count": len(asked), "pageLoads": sum(1 for _, url in asked if url == page.as_uri()),
                              "embeddedImages": sum(1 for _, url in asked if url.startswith("data:")), "other": other}
        check("S04", "the page asked for nothing but itself", not other, ", ".join(other)[:300])
        resources = json.loads(await cdp.js("JSON.stringify(performance.getEntriesByType('resource').map(r => r.name.slice(0, 40)))"))
        check("S04", "the page's own record of what it loaded names nothing outside the file", all(r.startswith("data:") for r in resources), str(resources)[:200])
        kept = json.loads(await cdp.js(KEPT_JS))
        result["kept"] = kept
        check("S04", "the browser kept nothing for the page", all(v in (0, "not available") for v in kept.values()), str(kept))
        errors = cdp.errors()
        result["pageErrors"] = errors
        check("S04", "the page raised no error", not errors, "; ".join(errors)[:300])
        result["device"]["online"] = await cdp.js("navigator.onLine")

        # asked on purpose, after the count above: the policy refuses it
        mark = len(cdp.events)
        guard = json.loads(await cdp.js(POLICY_JS))
        result["policyRefuses"] = guard
        directives = sorted(set(d for d, _ in guard["seen"]))
        check("S04", "the page's policy refuses a request made on purpose", guard["asked"] == "refused" and directives == ["connect-src", "img-src"], str(guard))
        await asyncio.sleep(0.5)
        await cdp.js("1")
        later = cdp.events[mark:]
        tried = dict((e["params"]["requestId"], e["params"]["request"]["url"]) for e in later if e["method"] == "Network.requestWillBeSent")
        stopped = dict((e["params"]["requestId"], e["params"].get("blockedReason")) for e in later if e["method"] == "Network.loadingFailed")
        answered = [e["params"]["requestId"] for e in later if e["method"] == "Network.responseReceived"]
        result["policyRefuses"]["stoppedBy"] = sorted(set(str(stopped.get(rid)) for rid in tried))
        check("S04", "the refused requests never left the page", all(stopped.get(rid) == "csp" for rid in tried) and not answered,
              f"{tried} {stopped} {answered}")

    listing_after = sorted(p.name for p in folder.iterdir())
    digests_after = dict((p.name, sha256(p)) for p in folder.iterdir())
    originals_after = dict((p.name, sha256(p)) for p in FIXTURES.iterdir())
    check("S04", "no file was written beside the page", listing_after == listing_before, str(sorted(set(listing_after) ^ set(listing_before))))
    check("S04", "every file opened is byte for byte what it was", digests_after == digests_before and originals_after == originals_before)
    result["files"] = dict((name, {"sha256": digests_before[name], "bytes": (folder / name).stat().st_size}) for name in listing_before)
    shutil.rmtree(folder, ignore_errors=True)

    result["passed"] = sum(1 for c in checks if c["passed"])
    result["failed"] = [c for c in checks if not c["passed"]]
    (out / "probe.json").write_text(json.dumps(result, indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    print(f"{result['passed']} of {len(checks)} checks passed; {out / 'probe.json'}")
    print(json.dumps(result["timings"], indent=1))
    return result


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--out", default=str(HERE / "dist" / "review-evidence"))
    ap.add_argument("--samples", type=int, default=5, help="times the main file is opened again in one browser")
    ap.add_argument("--large-mb", type=int, default=25, help="the size of the large file with photos")
    ap.add_argument("--browser", default=EDGE, help="another Chromium browser's program (default: Edge)")
    ap.add_argument("--tool-file", default="", help="an assessment file the published web tool saved, opened too")
    ap.add_argument("--tool-says", default="", help="a JSON file with what the web tool showed for it: {\"rail\": the score rail's text}")
    a = ap.parse_args()
    got = asyncio.run(run(Path(a.out), a.samples, a.large_mb, a.browser, a.tool_file, a.tool_says))
    raise SystemExit(1 if got["failed"] else 0)
