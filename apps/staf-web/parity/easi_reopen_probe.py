"""A saved EASI file reopened in the web app, driven in a browser (River Suite stream checks S14, S15).

What a person does, in headless Edge, against the app at ``--url`` (the published one by default):

1. ``--screen LAT,LON,ZOOM`` screens a public test site with the app's own Identify, Delineate and
   screening, adds a scenario with two ratings changed and another with the cross-section card moved to
   its next section, reads the worksheet and the report of each scenario, and presses Save.
   ``--screen2`` screens a second site and saves it as it is (a site where a source is absent leaves
   some metrics unrated). ``--files DIR`` takes the files and the readings of an earlier run in their
   place.
2. From the first saved file it writes files no tool writes: the screening marked with another scoring
   method, with none, with another method package, an evidence text edited, an evidence that is an
   object where EASI writes text, a rating that is no rating, a row's score changed, a row taken out,
   two rows with their names exchanged, totals the ratings do not give, rows marked as left out of the
   count, an override that is none, an index edited, an observation that cannot be used, a
   cross-section record that cannot be used, a row the report cannot draw, a site the map cannot draw,
   a site that stops Open part way, names exchanged under another method package, unrated rows filed
   under no function with no method named, a cross-section record where the site has no cross-section.
3. It opens every file through the header's Open on a new page, records each notice and dialog the page
   raised and whether a person could see it (the element on top at its place), reads the worksheet and
   the report again, and presses Save once more.
4. It opens each file that Save wrote: what Open put right or left out is said once, and what a file
   says of another method is said again.
5. ``--offline`` opens the first file once more in a browser that cannot reach the data host.

The readings are held to the two checks' expected results: a reopened screening shows what was saved,
with no new screening; a changed or missing scoring method is said where it is seen and survives Save;
what the reader did not use is said; an unrated metric stays unrated. Writes ``probe.json``, the files,
the reports and screenshots into ``--out`` (default ``dist/easi-reopen``, ignored by git).

    .venv\\Scripts\\python apps/staf-web/parity/easi_reopen_probe.py [--url URL] [--out DIR]
        [--screen 43.68913,-72.255669,16] [--screen2 LAT,LON,ZOOM] [--files DIR] [--offline]
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import copy
import csv
import hashlib
import io
import json
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
from pathlib import Path

import websockets

sys.path.insert(0, str(Path(__file__).resolve().parent))
from capture import ASSESS_JS, BASIN_JS, CLICK_JS, CLOSE_JS, EDGE, IDLE_JS, PICK_JS, STREAMS_JS, VIEW_JS  # noqa: E402

PORT = 9349
HERE = Path(__file__).resolve().parents[1]
LIVE = "https://usace-wrises.github.io/staf/app"
TOOL = "easi"
RATINGS = ("Good", "Fair", "Poor")
BANK_EROSION = "channel-and-floodplain-dynamics-bank-erosion-and-armoring-condition"

# every notification the page raises, as it appears: its text, and whether it is the element on top at
# its own place (a person can see it) or something lies over it
WATCH_JS = """(() => {
  if (window.__easiProbe) return true;
  const log = [];
  const seen = new WeakSet();
  const topOf = (el) => {
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return { onTop: null, over: 'no box' };
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    const inside = !!(top && (top === el || el.contains(top)));
    const name = top ? String((typeof top.className === 'string' && top.className) || top.id || top.tagName).slice(0, 80) : 'nothing';
    return { onTop: inside, over: inside ? '' : name };
  };
  const note = (el) => {
    if (seen.has(el)) return;
    seen.add(el);
    const text = () => ((el.querySelector('.shiny-notification-content-text') || el).textContent || '').replace(/\\s+/g, ' ').trim();
    const rec = { at: Math.round(performance.now()), id: el.id || '',
      type: [...el.classList].filter((c) => /^shiny-notification-(?!content|close)/.test(c)).join(' '),
      text: text(), onTop: null, over: '', goneAt: null };
    log.push(rec);
    setTimeout(() => { if (el.isConnected) { rec.text = text(); Object.assign(rec, topOf(el));
      rec.layer = getComputedStyle(el.parentElement).zIndex; } }, 400);
    const iv = setInterval(() => { if (!el.isConnected) { rec.goneAt = Math.round(performance.now()); clearInterval(iv); } }, 250);
  };
  const scan = () => document.querySelectorAll('.shiny-notification').forEach(note);
  new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  scan();
  window.__easiProbe = { notes: () => log, now: () => Math.round(performance.now()) };
  return true;
})()"""

# the dialog shown, or null
DIALOG_JS = """(() => {
  const m = document.querySelector('.modal.show');
  if (!m) return null;
  const box = m.querySelector('.modal-content');
  const r = box.getBoundingClientRect();
  const top = document.elementFromPoint(r.left + r.width / 2, r.top + 20);
  return JSON.stringify({ title: ((m.querySelector('.modal-title') || {}).textContent || '').trim(),
    lines: [...m.querySelectorAll('.modal-body p')].map((p) => p.textContent.replace(/\\s+/g, ' ').trim()).slice(0, 40),
    text: (m.querySelector('.modal-body') || m).innerText.trim().slice(0, 6000),
    buttons: [...m.querySelectorAll('.modal-footer button, .modal-footer a')].map((b) => b.textContent.trim()),
    onTop: !!(top && m.contains(top)) });
})()"""

# the worksheet as a person reads it: the scenario, the index, and each function in turn
STATE_JS = """(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="easi"]');
  const flat = (e) => (e ? e.innerText.replace(/\\s+/g, ' ').trim() : null);
  const q = (s) => sec.querySelector(s);
  const bars = {};
  sec.querySelectorAll('.easi-bar-row').forEach((b) => { bars[flat(b.querySelector('.easi-bar-label'))] = flat(b.querySelector('.easi-bar-val')); });
  const out = { scenario: flat(q('.staf-scen-name')),
    scenarios: [...sec.querySelectorAll('.staf-scen-item')].map((e) => ({ id: e.getAttribute('data-sc-id'),
      name: flat(e.querySelector('.staf-scen-item-name')), active: e.classList.contains('active') })),
    index: flat(q('.sfari-eci')), bars, progress: flat(q('.sfari-progress')), delta: flat(q('.staf-scen-delta')), functions: [] };
  const n = sec.querySelectorAll('.sfari-nav-fn').length;
  for (let i = 0; i < n; i++) {
    sec.querySelector('.sfari-nav-fn[data-idx="' + i + '"]').click();
    for (let k = 0; k < 60; k++) {
      await wait(50);
      const a = sec.querySelector('.sfari-nav-fn.active');
      if (a && a.getAttribute('data-idx') === String(i)) break;
    }
    await wait(90);
    const sel = q('select.easi-rate-sel');
    const dot = sec.querySelector('.sfari-nav-fn[data-idx="' + i + '"] .sfari-nav-dot');
    out.functions.push({ i, fn: flat(q('.easi-fn-name')), metric: flat(q('.staf-metric-name')), mid: sel ? sel.getAttribute('data-mid') : null,
      rating: sel ? sel.value : null, locked: sel ? sel.disabled : null, tag: flat(q('.staf-ev-tag')), evidence: flat(q('.staf-ev-val')),
      desktop: flat(q('.staf-suggest b')), warn: flat(q('.staf-metric-warn')), hint: flat(q('.easi-obs-hint')),
      score: flat(q('.easi-fscore-num')), band: flat(q('.easi-fscore-band')), auto: flat(q('.easi-auto-cue')),
      dot: dot ? dot.style.background : '' });
  }
  if (n) sec.querySelector('.sfari-nav-fn[data-idx="0"]').click();
  await wait(250);
  return JSON.stringify(out);
})()"""

# a click on the drawn stream line nearest the middle of the view, at the line's own middle
CLICK_LINE_JS = """(() => {
  const cont = document.querySelector('.staf-section[data-staf-tool="easi"] .leaflet-container');
  const L = window.L;
  let map = null;
  const fire = L.Evented.prototype.fire;
  L.Evented.prototype.fire = function () { if (!map && this instanceof L.Map) map = this; return fire.apply(this, arguments); };
  const r = cont.getBoundingClientRect();
  cont.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2 }));
  L.Evented.prototype.fire = fire;
  if (!map) return null;
  const size = map.getSize();
  const mid = map.containerPointToLayerPoint([size.x / 2, size.y / 2]);
  let best = null;
  for (const p of cont.querySelectorAll('.leaflet-staf-streams-pane path')) {
    const len = p.getTotalLength ? p.getTotalLength() : 0;
    if (len < 40) continue;
    const pt = p.getPointAtLength(len / 2);
    const d = Math.hypot(pt.x - mid.x, pt.y - mid.y);
    if (!best || d < best.d) best = { d, pt };
  }
  if (!best) return null;
  const layerPoint = L.point(best.pt.x, best.pt.y);
  const latlng = map.layerPointToLatLng(layerPoint);
  map.fire('click', { latlng, layerPoint, containerPoint: map.layerPointToContainerPoint(layerPoint), originalEvent: new MouseEvent('click') });
  return JSON.stringify([latlng.lat, latlng.lng]);
})()"""

ADD_SCENARIO_JS = """(async (name) => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="easi"]');
  const add = sec.querySelector('.staf-scen-link[data-sc-action="new"]');
  if (!add) return 'no Add';
  add.click();
  let field = null;
  for (let i = 0; i < 60 && !field; i++) { await wait(100); field = document.getElementById('easi-staf_sc_name'); }
  if (!field) return 'no dialog';
  await wait(400);
  field.value = name;
  field.dispatchEvent(new Event('input', { bubbles: true }));
  field.dispatchEvent(new Event('change', { bubbles: true }));
  document.getElementById('easi-staf_sc_save').click();
  for (let i = 0; i < 60; i++) { await wait(100); if (!document.querySelector('.modal.show') && !document.querySelector('.modal-backdrop')) break; }
  await wait(400);
  const shown = sec.querySelector('.staf-scen-name');
  return shown ? shown.textContent.trim() : 'no scenario bar';
})"""

# the shown function's rating changed to another one, as the select changes it
OVERRIDE_JS = """(async (idx) => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="easi"]');
  sec.querySelector('.sfari-nav-fn[data-idx="' + idx + '"]').click();
  await wait(500);
  const sel = sec.querySelector('select.easi-rate-sel');
  if (!sel || sel.disabled) return null;
  const from = sel.value;
  const to = from === 'Poor' ? 'Good' : 'Poor';
  sel.value = to;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(600);
  return JSON.stringify({ mid: sel.getAttribute('data-mid'), from, to });
})"""

# the cross-section card moved to its next section, on the first function whose card has one
XS_NEXT_JS = """(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="easi"]');
  const flat = (e) => (e ? e.innerText.replace(/\\s+/g, ' ').trim() : null);
  const n = sec.querySelectorAll('.sfari-nav-fn').length;
  for (let i = 0; i < n; i++) {
    sec.querySelector('.sfari-nav-fn[data-idx="' + i + '"]').click();
    await wait(500);
    const next = document.getElementById('easi-xs_next');
    if (!next) continue;
    const before = flat(document.getElementById('easi-xs_selector'));
    next.click();
    await wait(1500);
    const out = { i, fn: flat(sec.querySelector('.easi-fn-name')), before, after: flat(document.getElementById('easi-xs_selector')),
      evidence: flat(sec.querySelector('.staf-ev-val')) };
    sec.querySelector('.sfari-nav-fn[data-idx="0"]').click();
    await wait(300);
    return JSON.stringify(out);
  }
  return null;
})()"""

# what a file could bring into the page as markup: an element with a handler, an image or a class of its
# own. Watched from before the file is opened, so one that is on the page for a moment is still counted;
# ``flag`` is set only by a handler the file brought, if the page ran it.
INJECT_WATCH_JS = """(() => {
  if (window.__easiInjectWatch) return true;
  const st = { most: 0 };
  const look = () => { st.most = Math.max(st.most, document.querySelectorAll('[onmouseover], [onerror], img[src="x"], .staf-from-file').length); };
  new MutationObserver(look).observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  window.__easiInjectWatch = () => ({ marked: st.most, flag: window.easiInjected || 0 });
  return true;
})()"""
INJECT_JS = "JSON.stringify(window.__easiInjectWatch ? window.__easiInjectWatch() : null)"

SWITCH_JS = """(async (sid) => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="easi"]');
  const item = sec.querySelector('.staf-scen-item[data-sc-id="' + sid + '"]');
  if (!item) return false;
  item.click();
  await wait(700);
  return true;
})"""

# a download link pressed with ?capture=1: the file the page made (its name, size and bytes)
DOWNLOAD_JS = """(async (id) => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const a = document.getElementById(id);
  if (!a) return JSON.stringify({ error: 'no link ' + id });
  for (let i = 0; i < 100 && a.classList.contains('disabled'); i++) await wait(100);
  if (a.classList.contains('disabled')) return JSON.stringify({ error: 'the link is disabled' });
  const made = () => (window.stafDownloads ? window.stafDownloads() : []).filter((f) => f.id === id);
  const before = made().length;
  a.removeAttribute('target');
  a.click();
  for (let i = 0; i < 600 && made().length === before; i++) await wait(100);
  const got = made();
  if (got.length === before) return JSON.stringify({ error: 'no file was made' });
  const f = got[got.length - 1];
  return JSON.stringify({ filename: f.filename, size: f.size, base64: f.base64 });
})"""

OPEN_REPORT_JS = """(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="easi"]');
  const b = sec.querySelector('[data-report="1"]');
  if (!b) return false;
  b.click();
  let last = -1, same = 0;
  for (let i = 0; i < 300 && same < 5; i++) {
    await wait(200);
    const m = document.querySelector('.modal.show .modal-body');
    const n = m ? m.innerText.length : -1;
    same = n > 0 && n === last ? same + 1 : 0;
    last = n;
  }
  return same >= 5;
})()"""

BUILD_JS = "JSON.stringify([...document.querySelectorAll('script[src]')].map((s) => s.getAttribute('src')).filter((s) => /index-/.test(s)))"
STATS_JS = "JSON.stringify(window.stafStats ? window.stafStats() : null)"
STEP_JS = """(() => {
  const sec = document.querySelector('.staf-section[data-staf-tool="easi"]');
  const head = sec.querySelector('.easi-leftpane .easi-pane-head');
  const ws = document.getElementById('easi-worksheet');
  // what is drawn on the map over its tiles and stream lines: a site's watershed, reach and pin
  const drawn = sec.querySelectorAll('.leaflet-overlay-pane path, .leaflet-marker-pane img').length;
  return JSON.stringify({ head: head ? head.textContent.replace(/\\s+/g, ' ').trim() : '', worksheet: !!(ws && ws.innerText.trim()), drawn });
})()"""


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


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
            d = r["exceptionDetails"]
            raise RuntimeError(f"page script failed: {d.get('text')} {d.get('exception', {}).get('description', '')}")
        return (r.get("result") or {}).get("value")

    def requests(self, since: int = 0) -> list:
        return [e["params"]["request"]["url"] for e in self.events[since:] if e["method"] == "Network.requestWillBeSent"]

    def errors(self, since: int = 0) -> list:
        out = []
        for e in self.events[since:]:
            p = e["params"]
            if e["method"] == "Runtime.exceptionThrown":
                d = p["exceptionDetails"]
                out.append("exception: " + str(d.get("exception", {}).get("description", d.get("text")))[:400])
            elif e["method"] == "Runtime.consoleAPICalled" and p.get("type") == "error":
                out.append("console: " + " ".join(str(a.get("value", a.get("description", ""))) for a in p.get("args", []))[:400])
        return out


class Browser:
    """Headless Edge with a new profile; its downloads go into ``downloads``."""

    def __init__(self, downloads: Path, blocked: list | None = None, executable: str = EDGE, width: int = 1440, height: int = 900):
        self.executable = executable
        self.size = (width, height)
        self.downloads = downloads
        self.blocked = blocked or []

    async def __aenter__(self) -> Cdp:
        self.profile = Path(tempfile.mkdtemp(prefix="staf-easi-probe-"))
        flags = [self.executable, "--headless=new", f"--remote-debugging-port={PORT}", f"--user-data-dir={self.profile}",
                 f"--window-size={self.size[0]},{self.size[1]}", "--no-first-run", "--no-default-browser-check",
                 "--disable-extensions", "--disable-component-update", "--disable-sync", "--disable-default-apps",
                 # a local preview's certificate is self-signed
                 "--ignore-certificate-errors"]
        if self.blocked:
            flags.append("--host-resolver-rules=" + ", ".join(f"MAP {h} ~NOTFOUND" for h in self.blocked))
        # (a busy machine, or the last browser still letting go of the port, can take a while: the start is
        # waited for up to a minute, and tried once more)
        pages = []
        for attempt in range(2):
            self.proc = subprocess.Popen(flags + ["about:blank"])
            for _ in range(600):
                try:
                    pages = [t for t in json.loads(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json").read())
                             if t.get("type") == "page"]
                    if pages:
                        break
                except OSError:
                    pass
                await asyncio.sleep(0.1)
            if pages:
                break
            self.proc.terminate()
            await asyncio.sleep(3.0)
        if not pages:
            raise RuntimeError("the browser did not start")
        version = json.loads(urllib.request.urlopen(f"http://127.0.0.1:{PORT}/json/version").read())
        self.downloads.mkdir(parents=True, exist_ok=True)
        # the browser saves into this folder only for as long as this connection stays open: closed, it
        # goes back to the person's own Downloads folder, so it is held until the browser ends
        self.whole = websockets.connect(version["webSocketDebuggerUrl"], max_size=1 << 27)
        whole = await self.whole.__aenter__()
        await whole.send(json.dumps({"id": 1, "method": "Browser.setDownloadBehavior",
                                     "params": {"behavior": "allow", "downloadPath": str(self.downloads.resolve()), "eventsEnabled": True}}))
        await whole.recv()
        # each download the browser begins, and how far it is: the browser writes a download under a
        # temporary name in the person's own Downloads folder first and moves it when it is whole, so a
        # browser ended in between leaves that unfinished file there (__aexit__ waits for each)
        self.saving: dict = {}

        async def follow() -> None:
            try:
                async for raw in whole:
                    msg = json.loads(raw)
                    p = msg.get("params") or {}
                    if msg.get("method") == "Browser.downloadWillBegin":
                        self.saving[p.get("guid")] = "inProgress"
                    elif msg.get("method") == "Browser.downloadProgress":
                        self.saving[p.get("guid")] = p.get("state", "inProgress")
            except Exception:  # noqa: BLE001 - the connection closing ends it
                pass

        self.follower = asyncio.ensure_future(follow())
        self.conn = websockets.connect(pages[0]["webSocketDebuggerUrl"], max_size=1 << 28)
        ws = await self.conn.__aenter__()
        cdp = Cdp(ws)
        cdp.browser = version.get("Browser", "")
        await cdp.call("Emulation.setDeviceMetricsOverride", width=self.size[0], height=self.size[1], deviceScaleFactor=1, mobile=False)
        for domain in ("Page", "Runtime", "Network", "Log", "DOM"):
            await cdp.call(f"{domain}.enable")
        return cdp

    async def __aexit__(self, *exc):
        try:
            # (a download just asked for is given a moment to begin, then each one its time to finish)
            await asyncio.sleep(0.5)
            end = time.monotonic() + 20
            while time.monotonic() < end and any(state == "inProgress" for state in self.saving.values()):
                await asyncio.sleep(0.1)
            await asyncio.sleep(0.3)
            self.follower.cancel()
            await self.conn.__aexit__(*exc)
            await self.whole.__aexit__(*exc)
        finally:
            self.proc.terminate()
            try:
                self.proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                self.proc.kill()
            for _ in range(20):
                shutil.rmtree(self.profile, ignore_errors=True)
                if not self.profile.exists():
                    break
                time.sleep(0.25)


async def start(cdp: Cdp, url: str) -> None:
    """The EASI page, loaded and at rest, with the watcher in it."""
    await cdp.call("Page.navigate", url=f"{url}/?tool={TOOL}&capture=1")
    end = time.monotonic() + 120
    while time.monotonic() < end:
        await asyncio.sleep(0.5)
        try:
            if await cdp.js(IDLE_JS):
                break
        except RuntimeError:
            pass                                    # the page is between documents
    else:
        raise RuntimeError("the page did not come to rest: " + "; ".join(cdp.errors()[-3:]))
    await asyncio.sleep(3.0)
    await cdp.js(WATCH_JS)


async def shot(cdp: Cdp, path: Path) -> None:
    got = await cdp.call("Page.captureScreenshot", format="png")
    path.write_bytes(base64.b64decode(got["data"]))


async def settle(cdp: Cdp, least: float = 3.0, most: float = 300.0) -> str | None:
    """The worksheet's text once it has stood still for three seconds (None when there is none)."""
    last, same, t0 = None, 0, time.monotonic()
    while time.monotonic() - t0 < most:
        await asyncio.sleep(0.5)
        text = await cdp.js(ASSESS_JS)
        same = same + 1 if text == last else 0
        last = text
        if same >= 6 and time.monotonic() - t0 >= least:
            break
    return last


async def download(cdp: Cdp, link: str) -> dict:
    got = json.loads(await cdp.js(f"{DOWNLOAD_JS}({json.dumps(link)})"))
    if "error" in got:
        return got
    got["bytes"] = base64.b64decode(got.pop("base64"))
    return got


async def read_scenarios(cdp: Cdp, out: Path, stem: str, report: bool = True) -> dict:
    """Each scenario shown in turn: the worksheet as read, and the report's text and CSV."""
    first = json.loads(await cdp.js(STATE_JS))
    shown = first["scenario"]
    ids = [s["id"] for s in first["scenarios"]] or [None]
    res = {"shown": shown, "order": [s["name"] for s in first["scenarios"]], "scenarios": {}}
    for sid in ids:
        if sid is not None:
            await cdp.js(f"{SWITCH_JS}({json.dumps(sid)})")
        st = json.loads(await cdp.js(STATE_JS))
        rec = {"id": sid, "state": st}
        if report:
            if await cdp.js(OPEN_REPORT_JS):
                d = json.loads(await cdp.js(DIALOG_JS) or "null") or {}
                rec["reportText"] = d.get("text", "")
                (out / f"{stem}.{sid or 'only'}.report.txt").write_text(rec["reportText"], encoding="utf-8", newline="\n")
                got = await download(cdp, "easi-dl_csv")
                if "bytes" in got:
                    rec["csvSha256"] = sha256(got["bytes"])
                    rec["csvName"] = got["filename"]
                    rec["csvSummary"] = _summary(got["bytes"].decode("utf-8-sig"))
                    (out / f"{stem}.{sid or 'only'}.report.csv").write_bytes(got["bytes"])
                else:
                    rec["csvError"] = got.get("error")
                await cdp.js(CLOSE_JS)
            else:
                rec["reportError"] = "the report did not open"
        res["scenarios"][st["scenario"]] = rec
    # back on the scenario the page showed
    back = next((s["id"] for s in first["scenarios"] if s["name"] == shown), None)
    if back is not None:
        await cdp.js(f"{SWITCH_JS}({json.dumps(back)})")
    return res


async def screen(cdp: Cdp, url: str, where: tuple, out: Path, stem: str, alternative: bool) -> dict:
    """A site screened as a person screens it, then saved."""
    lat, lon, zoom = where
    await start(cdp, url)
    res: dict = {"where": [lat, lon, zoom], "build": json.loads(await cdp.js(BUILD_JS))}
    stats0 = json.loads(await cdp.js(STATS_JS) or "null")
    if not await cdp.js(f"{VIEW_JS}({lat}, {lon}, {zoom})"):
        raise RuntimeError("could not find the map")
    last, same, end = None, 0, time.monotonic() + 180
    while time.monotonic() < end and same < 3:
        await asyncio.sleep(1.0)
        count = await cdp.js(STREAMS_JS)
        same = same + 1 if count == last and count is not None and count >= 0 else 0
        last = count
    res["streamPaths"] = last
    await asyncio.sleep(1.0)
    clicked = await cdp.js(f"{CLICK_JS}({lat}, {lon})") if alternative else await cdp.js(CLICK_LINE_JS)
    if not clicked:
        raise RuntimeError("could not click a stream")
    res["clicked"] = [lat, lon] if alternative else json.loads(clicked)
    last, same, end = None, 0, time.monotonic() + 180
    await asyncio.sleep(1.0)
    while time.monotonic() < end and same < 3:
        await asyncio.sleep(1.0)
        text = await cdp.js(PICK_JS)
        same = same + 1 if text is not None and text == last else 0
        last = text
    res["pick"] = last
    print(f"{stem}: pick says {last!r}", flush=True)
    await cdp.js("document.getElementById('easi-delineate').click()")
    head, end = None, time.monotonic() + 600
    while time.monotonic() < end and head is None:
        await asyncio.sleep(2.0)
        head = await cdp.js(BASIN_JS)
    res["basin"] = head
    print(f"{stem}: delineate says {head!r}", flush=True)
    if not head or head.startswith("error"):
        raise RuntimeError(f"the site was not delineated: {head}")
    await asyncio.sleep(4.0)
    await cdp.js("document.getElementById('easi-run_screening').click()")
    text = await settle(cdp, least=8.0, most=900.0)
    if not text or text.startswith("error"):
        raise RuntimeError(f"the screening did not finish: {text}")
    res["siteReads"] = _delta(stats0, json.loads(await cdp.js(STATS_JS) or "null"))
    # the screening opens its report by itself
    for _ in range(60):
        await asyncio.sleep(0.5)
        if await cdp.js("!!document.querySelector('.modal.show')"):
            break
    await asyncio.sleep(1.5)
    await cdp.js(CLOSE_JS)
    await shot(cdp, out / f"{stem}.screened.png")
    if alternative:
        res["added"] = await cdp.js(f"{ADD_SCENARIO_JS}({json.dumps('Reconnected reach')})")
        res["overrides"] = [json.loads(x) for x in [await cdp.js(f"{OVERRIDE_JS}({i})") for i in (0, 5)] if x]
        print(f"{stem}: scenario {res['added']!r}, ratings changed {res['overrides']}", flush=True)
        # a third scenario whose cross-section card shows another section: a record for each metric it rates
        res["added2"] = await cdp.js(f"{ADD_SCENARIO_JS}({json.dumps('Another section')})")
        moved = await cdp.js(XS_NEXT_JS)
        res["section"] = json.loads(moved) if moved else None
        print(f"{stem}: scenario {res['added2']!r}, section {res['section']}", flush=True)
    res["before"] = await read_scenarios(cdp, out, f"{stem}.before")
    got = await download(cdp, "easi-save_session")
    if "bytes" not in got:
        raise RuntimeError(f"Save made no file: {got}")
    (out / f"{stem}.json").write_bytes(got["bytes"])
    res["file"] = {"name": f"{stem}.json", "savedAs": got["filename"], "bytes": len(got["bytes"]), "sha256": sha256(got["bytes"])}
    res["errors"] = cdp.errors()
    print(f"{stem}: saved {len(got['bytes'])} bytes, shown {res['before']['shown']!r}", flush=True)
    return res


def _summary(text: str) -> dict:
    """The report CSV's summary: its label and value pairs, down to the first blank line."""
    out: dict = {}
    for row in csv.reader(io.StringIO(text)):
        if not row:
            break
        if len(row) >= 2:
            out[row[0]] = row[1]
    return out


def _delta(a: dict | None, b: dict | None) -> dict | None:
    if not b:
        return None
    a = a or {}                                     # the page counts nothing until it first reads its data
    return {k: b[k] - (a.get(k) or 0) for k in ("requests", "bytes", "cacheHits", "cacheBytes") if isinstance(b.get(k), (int, float))}


def variants(saved: dict, subset: dict | None = None) -> dict:
    """Files no tool writes, each with one thing changed in the saved one (or in the partly rated one);
    and what was changed."""
    out: dict = {}
    notes: dict = {}

    def make(name: str, what: str, base: dict | None = None):
        f = copy.deepcopy(base or saved)
        out[name] = f
        notes[name] = what
        return f

    f = make("method-changed", "toolData.method names another method version and package")
    m = f["toolData"]["method"]
    m["method_version"] = "b2e3033116e3"
    m.setdefault("package", {})["version"] = 1
    m["package"]["package_digest"] = "sha256:" + "1" * 64

    f = make("method-missing", "toolData.method is empty")
    f["toolData"]["method"] = {}

    f = make("method-package-changed", "the same method version, another method package digest")
    f["toolData"]["method"].setdefault("package", {})["package_digest"] = "sha256:" + "2" * 64

    f = make("evidence-edited", "the first metric's evidence text is edited in the file")
    row = f["toolData"]["screening"]["report"]["metricRows"][0]
    row["valueText"] = "EDITED IN THE FILE 123.4"
    row["generatedValueText"] = "EDITED IN THE FILE 123.4"
    notes["evidence-edited"] += f" ({row['metricId']})"

    items = saved["scenarios"]["items"]
    alt = next((k for k, s in enumerate(items) if s.get("id") != "existing"), None)
    if alt is not None:
        f = make("override-not-a-rating", "one of the alternative's overrides is not Good, Fair or Poor")
        ov = f["scenarios"]["items"][alt]["state"].setdefault("overrides", {})
        mid = next(iter(ov), f["toolData"]["screening"]["report"]["metricRows"][0]["metricId"])
        ov[mid] = "Excellent"
        notes["override-not-a-rating"] += f" ({mid})"

        f = make("override-unknown-metric", "the alternative overrides a metric the screening does not have")
        f["scenarios"]["items"][alt]["state"].setdefault("overrides", {})["no-such-metric"] = "Poor"

        f = make("observation-unusable", "the alternative's bank observation holds words, not percentages")
        f["scenarios"]["items"][alt]["state"]["observed"] = {BANK_EROSION: {"erodingBankPct": "lots", "armoredBankPct": "some"}}

    f = make("rating-not-a-rating", "a metric's saved rating is not Good, Fair or Poor")
    rows = f["toolData"]["screening"]["report"]["metricRows"]
    row = next((r for r in rows if r.get("generatedRating") in RATINGS), rows[0])
    row["generatedRating"] = "Excellent"
    row["rating"] = "Excellent"
    notes["rating-not-a-rating"] += f" ({row['metricId']})"

    f = make("index-edited", "the saved report's index is edited, its rows are not")
    rep = f["toolData"]["screening"]["report"]
    rep["ecosystemConditionIndex"] = 0.99
    rep["ecosystemConditionIndexRaw"] = 0.99

    f = make("evidence-not-text", "the first metric's evidence is an object where EASI writes text")
    row = f["toolData"]["screening"]["report"]["metricRows"][0]
    # (an attribute's name has its underscores written as hyphens, so the handlers here have none)
    row["valueText"] = {"onmouseover": "window.easiInjected=1", "x><img src=x onerror=window.easiInjected=2>": "y"}
    row["generatedValueText"] = {"class": "staf-from-file", "style": "position:fixed"}
    notes["evidence-not-text"] += f" ({row['metricId']})"

    f = make("row-score-edited", "a rated metric's own function score is changed, its rating is not")
    rows = f["toolData"]["screening"]["report"]["metricRows"]
    row = next((r for r in rows if r.get("generatedRating") in RATINGS), rows[0])
    row["functionScore"] = 2 if row.get("functionScore") != 2 else 14
    notes["row-score-edited"] += f" ({row['metricId']})"

    f = make("row-missing", "the screening's last row is taken out")
    gone = f["toolData"]["screening"]["report"]["metricRows"].pop()
    notes["row-missing"] += f" ({gone['metricId']})"

    f = make("names-exchanged", "two rows with different ratings have their names, functions and disciplines exchanged")
    rows = f["toolData"]["screening"]["report"]["metricRows"]
    a = next((r for r in rows if r.get("generatedRating") in RATINGS), rows[0])
    b = next((r for r in rows if r.get("generatedRating") in RATINGS and r["generatedRating"] != a.get("generatedRating")), rows[-1])
    for key in ("name", "functionName", "discipline"):
        a[key], b[key] = b.get(key), a.get(key)
    notes["names-exchanged"] += f" ({a['metricId']} and {b['metricId']})"

    f = make("names-exchanged-other-package", "the same two rows exchanged, in a file that names this method version with another method package digest")
    rows = f["toolData"]["screening"]["report"]["metricRows"]
    a = next((r for r in rows if r.get("generatedRating") in RATINGS), rows[0])
    b = next((r for r in rows if r.get("generatedRating") in RATINGS and r["generatedRating"] != a.get("generatedRating")), rows[-1])
    for key in ("name", "functionName", "discipline"):
        a[key], b[key] = b.get(key), a.get(key)
    f["toolData"]["method"].setdefault("package", {})["package_digest"] = "sha256:" + "2" * 64

    f = make("totals-edited", "the saved report's count of rated metrics and its coverage message are edited, its rows and index are not")
    rep = f["toolData"]["screening"]["report"]
    rep["computedCount"] = 3
    rep.setdefault("coverage", {})["statusMessage"] = "Field validated"

    f = make("cannot-be-shown", "a row holds a word where the report reads a record (its riparian detail)")
    f["toolData"]["screening"]["report"]["metricRows"][0]["ripVeg"] = "x"

    outline = ((saved.get("delineation") or {}).get("watershed_geojson") or {}).get("features") or []
    if outline and isinstance(outline[0].get("geometry"), dict):
        f = make("site-not-drawable", "the site's watershed outline holds a word where its coordinates are, so the map cannot draw it")
        f["delineation"]["watershed_geojson"]["features"][0]["geometry"]["coordinates"] = "x"

    scored = ((saved.get("delineation") or {}).get("siteAnchor") or {}).get("scoredReach") or {}
    if scored.get("snapLat") is not None and scored.get("snapLon") is not None:
        f = make("route-unusable", "the site is marked as scored at another reach than the one clicked, and the clicked reach holds a word "
                 "where its longitude is: the watershed can be drawn, the line between the two reaches cannot")
        a = f["delineation"]["siteAnchor"]
        a["anchorKind"] = "hrSurrogate"
        a.setdefault("selectedSite", {"snapLat": scored["snapLat"], "snapLon": scored["snapLon"], "snapDistFt": 0})
        a["clickedStream"] = {"snapLat": scored["snapLat"], "snapLon": "x"}

    if subset is not None:
        f = make("left-out-rows", "every unrated row of the partly rated screening is marked as left out of the count", subset)
        marked = 0
        for row in f["toolData"]["screening"]["report"]["metricRows"]:
            if row.get("generatedRating") not in RATINGS:
                row["status"] = "excluded"
                marked += 1
        notes["left-out-rows"] += f" ({marked} rows)"

        f = make("unfiled-rows-no-method", "the partly rated screening names no method, and each of its unrated rows is filed under no function", subset)
        f["toolData"]["method"] = {}
        for row in f["toolData"]["screening"]["report"]["metricRows"]:
            if row.get("generatedRating") not in RATINGS:
                row["functionId"] = "none"

        cross = subset["toolData"]["screening"]["report"].get("crossSection") or {}
        if not cross.get("candidates") and not cross.get("geom"):
            f = make("xs-record-invented", "the partly rated screening has no cross-section, and its scenario holds a cross-section record, "
                     "written by hand, that rates each of its unrated metrics Good", subset)
            unrated = [row["metricId"] for row in f["toolData"]["screening"]["report"]["metricRows"] if row.get("generatedRating") not in RATINGS]
            st = f["scenarios"]["items"][0].setdefault("state", {})
            st.setdefault("overrides", {})
            st["geomText"], st["geomScoring"] = {}, {}
            for mid in unrated:
                st["overrides"][mid] = "Good"
                st["geomText"][mid] = "entrenchment ratio 3.10 (section at 600 ft)"
                st["geomScoring"][mid] = {"methodKey": "entrenchment-ratio", "generatedRating": "Good", "inputs": [{"key": "er", "value": 3.1}], "context": {}}
            st["geomOwned"] = sorted(unrated)
            st["geomReason"] = "scrolled"
            st["xsSel"] = 5

    xs = next((k for k, s in enumerate(items) if (s.get("state") or {}).get("geomOwned")), None)
    if xs is not None:
        f = make("xs-record-unusable", "a metric's cross-section record holds no text where EASI writes its text")
        state = f["scenarios"]["items"][xs]["state"]
        mid = state["geomOwned"][0]
        state.setdefault("geomText", {})[mid] = True
        notes["xs-record-unusable"] += f" ({mid} in {items[xs].get('name')})"
    return {"files": out, "what": notes}


async def open_file(cdp: Cdp, url: str, path: Path, out: Path, stem: str, read: bool = True, resave: bool = True) -> dict:
    """The file opened through the header's Open on a new page; what the page said and shows."""
    await start(cdp, url)
    res: dict = {"file": path.name, "sha256": sha256(path.read_bytes()), "build": json.loads(await cdp.js(BUILD_JS))}
    mark = len(cdp.events)
    t0 = await cdp.js("window.__easiProbe.now()")
    stats0 = json.loads(await cdp.js(STATS_JS) or "null")
    await cdp.js(INJECT_WATCH_JS)
    doc = await cdp.call("DOM.getDocument", depth=0)
    node = await cdp.call("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector="#easi-load_session")
    await cdp.call("DOM.setFileInputFiles", files=[str(path.resolve())], nodeId=node["nodeId"])
    dialogs: list = []
    pictured = False
    last, same, began = None, 0, time.monotonic()
    while time.monotonic() - began < 240:
        await asyncio.sleep(0.5)
        if not pictured and await cdp.js("!!document.querySelector('.shiny-notification')"):
            # the page with its notice up, as a person sees it
            pictured = True
            await asyncio.sleep(0.4)
            await shot(cdp, out / f"{stem}.notice.png")
        d = await cdp.js(DIALOG_JS)
        if d:
            rec = json.loads(d)
            rec["atSeconds"] = round(time.monotonic() - began, 1)
            dialogs.append(rec)
            await shot(cdp, out / f"{stem}.dialog-{len(dialogs)}.png")
            await cdp.js(CLOSE_JS)
            same = 0
            continue
        text = await cdp.js(ASSESS_JS)
        same = same + 1 if text == last else 0
        last = text
        if same >= 6 and time.monotonic() - began >= 7.0:
            break
    res["dialogs"] = dialogs
    res["step"] = json.loads(await cdp.js(STEP_JS))
    notes = [n for n in json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())")) if n["at"] >= t0]
    res["notices"] = notes
    res["openReads"] = _delta(stats0, json.loads(await cdp.js(STATS_JS) or "null"))
    urls = cdp.requests(mark)
    hosts: dict = {}
    for u in urls:
        h = urllib.parse.urlsplit(u).netloc or u.split(":", 1)[0]
        hosts[h] = hosts.get(h, 0) + 1
    res["requestsAfterOpen"] = {"count": len(urls), "byHost": hosts,
                                "notTiles": sorted({u.split("?")[0] for u in urls if "basemap.nationalmap.gov" not in u and not u.startswith(("data:", "blob:"))})[:80]}
    await shot(cdp, out / f"{stem}.opened.png")
    if read and res["step"]["worksheet"]:
        try:
            res["after"] = await read_scenarios(cdp, out, f"{stem}.after")
        except RuntimeError as err:
            res["readError"] = str(err)[:600]
        res["injected"] = json.loads(await cdp.js(INJECT_JS))
        if resave:
            got = await download(cdp, "easi-save_session")
            if "bytes" in got:
                (out / f"{stem}.resaved.json").write_bytes(got["bytes"])
                again = json.loads(got["bytes"].decode("utf-8"))
                res["resaved"] = {"bytes": len(got["bytes"]), "method": (again.get("toolData") or {}).get("method"),
                                  "scenarios": [s.get("name") for s in (again.get("scenarios") or {}).get("items", [])],
                                  "index": (((again.get("toolData") or {}).get("screening") or {}).get("report") or {}).get("ecosystemConditionIndex"),
                                  "computedCount": (((again.get("toolData") or {}).get("screening") or {}).get("report") or {}).get("computedCount")}
            else:
                res["resaved"] = got
    res["errors"] = cdp.errors(mark)
    res["sha256After"] = sha256(path.read_bytes())
    said = "; ".join(d["title"] for d in dialogs) or "no dialog"
    print(f"{stem}: {said}; notices {[(n['text'][:50], n['onTop']) for n in notes]}; index "
          f"{((res.get('after') or {}).get('scenarios') or {}).get((res.get('after') or {}).get('shown'), {}).get('state', {}).get('index')}", flush=True)
    return res


def _same_view(a: dict, b: dict) -> list:
    """What differs between a scenario read before Save and after Open (nothing when the same)."""
    diffs = []
    for key in ("index", "bars", "progress"):
        if a["state"].get(key) != b["state"].get(key):
            diffs.append(f"{key}: {a['state'].get(key)!r} then {b['state'].get(key)!r}")
    fa, fb = a["state"]["functions"], b["state"]["functions"]
    if len(fa) != len(fb):
        diffs.append(f"functions: {len(fa)} then {len(fb)}")
    for x, y in zip(fa, fb):
        for key in ("mid", "rating", "tag", "evidence", "desktop", "score", "band", "auto", "warn"):
            if x.get(key) != y.get(key):
                diffs.append(f"{x.get('fn')}: {key} {x.get(key)!r} then {y.get(key)!r}")
    if a.get("csvSha256") != b.get("csvSha256"):
        diffs.append("the report's CSV differs")
    return diffs


def checks(res: dict) -> list:
    out: list = []

    def add(cid: str, stage: str, what: str, ok, detail: str = "") -> None:
        out.append({"id": cid, "stage": stage, "what": what, "passed": None if ok is None else bool(ok), "detail": detail})

    made, opens = res.get("made") or {}, res.get("opens") or {}
    one = made.get("site1") or {}
    saved = opens.get("as-saved") or {}
    if saved:
        seen = [n for n in saved.get("notices", []) if n["text"].startswith("Assessment loaded")]
        add("S14-01", "S14", "The saved file opens on the Assessment step, with its worksheet", saved["step"]["worksheet"], saved["step"]["head"])
        add("S14-02", "S14", "It opens on the scenario it was saved on", (saved.get("after") or {}).get("shown") == (one.get("before") or {}).get("shown"),
            f"saved on {(one.get('before') or {}).get('shown')!r}, opened on {(saved.get('after') or {}).get('shown')!r}")
        diffs = []
        for name, before in ((one.get("before") or {}).get("scenarios") or {}).items():
            after = ((saved.get("after") or {}).get("scenarios") or {}).get(name)
            diffs += [f"{name}: missing after Open"] if after is None else [f"{name}: {d}" for d in _same_view(before, after)]
        add("S14-03", "S14", "Every scenario reads as it did before Save: index, sub-indices, each rating, evidence and score, and the report",
            not diffs and bool(one.get("before")), "; ".join(diffs[:6]) or f"{len((one.get('before') or {}).get('scenarios') or {})} scenarios, the reports' CSV byte for byte")
        reads = saved.get("openReads") or {}
        add("S14-04", "S14", "Open runs no new screening", not any("Computing" in (n["text"] or "") or n["id"] == "shiny-notification-stage" for n in saved.get("notices", [])),
            f"no screening started; Open read {reads.get('requests')} data files ({reads.get('bytes')} bytes) for the site's map and cross-section card, "
            f"where picking, delineating and screening the site read {(one.get('siteReads') or one.get('screeningReads') or {}).get('requests')}")
        add("S14-05", "S14", "A file the tool saved opens with nothing to say", not saved.get("dialogs"), "; ".join(d["title"] for d in saved.get("dialogs", [])) or "no dialog")
        add("S14-06", "S14", "The opened file's bytes are unchanged", saved.get("sha256") == saved.get("sha256After"), saved.get("sha256", "")[:16])
        add("S14-07", "S14", "Saved again, the file names the method its screening ran under",
            ((saved.get("resaved") or {}).get("method") or {}).get("method_version") == (res.get("savedMethod") or {}).get("method_version"),
            str(((saved.get("resaved") or {}).get("method") or {}).get("method_version")))
        add("NOTE-01", "page", "The page's own notice on Open is seen (\"Assessment loaded. Resuming.\")", bool(seen) and all(n["onTop"] for n in seen),
            "; ".join(f"{n['text']!r} on top: {n['onTop']}" + (f", under {n['over']!r}" if n['over'] else "") + f", layer {n.get('layer')}" for n in seen) or "not raised")

    ev = opens.get("evidence-edited") or {}
    if ev:
        texts = [f.get("evidence") for rec in ((ev.get("after") or {}).get("scenarios") or {}).values() for f in rec["state"]["functions"]]
        add("S14-08", "S14", "The evidence shown is the file's own (an edited text shows as edited: nothing was fetched again)",
            any(t and "EDITED IN THE FILE" in t for t in texts), next((t for t in texts if t and "EDITED" in t), "the edited text is not on the page"))

    def said(rec: dict, *words: str) -> tuple:
        """Whether a person was told: a dialog, or a notice on top, holding every word."""
        for d in rec.get("dialogs", []):
            text = d["title"] + " " + d["text"]
            if all(w.lower() in text.lower() for w in words) and d["onTop"]:
                return True, "dialog: " + " | ".join(d["lines"])[:300]
        for n in rec.get("notices", []):
            if all(w.lower() in n["text"].lower() for w in words):
                return bool(n["onTop"]), f"notice on top: {n['onTop']}, under {n['over']!r}: {n['text'][:220]}"
        return False, "nothing said"

    ch = opens.get("method-changed") or {}
    if ch:
        ok, how = said(ch, "b2e3033116e3")
        add("S14-09", "S14", "A screening that ran under another method: the page says so where a person sees it, naming both", ok, how)
        ok2, how2 = said(ch, "b2e3033116e3", "ratings", "this EASI's method")
        add("S14-10", "S14", "It says what is the file's and what this EASI worked out", ok2, how2)
        kept = ((ch.get("resaved") or {}).get("method") or {}).get("method_version")
        add("S14-11", "S14", "Saved again, the file still names the method the screening ran under", kept == "b2e3033116e3", f"the saved file names {kept!r}")
        lines = [(rec.get("csvSummary") or {}).get("Scoring method", "") for rec in ((ch.get("after") or {}).get("scenarios") or {}).values()]
        add("S14-12", "S14", "The report's file names the method the screening ran under, in every scenario",
            bool(lines) and all("b2e3033116e3" in x for x in lines), (lines[0] if lines else "no report read")[:260])
    mm = opens.get("method-missing") or {}
    if mm:
        ok, how = said(mm, "method")
        add("S14-13", "S14", "A file that names no method: the page says so", ok, how)
        add("S14-14", "S14", "Saved again, it is not given this EASI's method as if it had run under it",
            not ((mm.get("resaved") or {}).get("method") or {}).get("method_version"), f"the saved file names {((mm.get('resaved') or {}).get('method') or {}).get('method_version')!r}")
        lines = [(rec.get("csvSummary") or {}).get("Scoring method", "") for rec in ((mm.get("after") or {}).get("scenarios") or {}).values()]
        add("S14-21", "S14", "Its report's file does not credit this EASI's method with the ratings",
            bool(lines) and all("does not name" in x for x in lines), (lines[0] if lines else "no report read")[:260])
    mp = opens.get("method-package-changed") or {}
    if mp:
        ok, how = said(mp, "package")
        add("S14-15", "S14", "The same method version from another method package: the page says so", ok, how)

    for key, cid, what, word in (("override-not-a-rating", "S14-16", "A rating changed by hand that is no rating: the page says it was not used", "Excellent"),
                                 ("override-unknown-metric", "S14-17", "A rating changed by hand on a metric the screening lacks: the page says it was not used", "no-such-metric"),
                                 ("rating-not-a-rating", "S14-18", "A saved rating that is no rating: the page says the metric is left unrated", "Excellent"),
                                 ("index-edited", "S14-19", "A saved index the rows do not give: the page says what it worked out", "0.99")):
        rec = opens.get(key) or {}
        if rec:
            ok, how = said(rec, word)
            add(cid, "S14", what, ok, how)
    rn = opens.get("rating-not-a-rating") or {}
    if rn:
        ex = (((rn.get("after") or {}).get("scenarios") or {}).get("Existing Conditions") or {}).get("state") or {}
        blank = [f for f in ex.get("functions", []) if not f.get("rating")]
        total = len(ex.get("functions", []))
        add("S14-22", "S14", "That metric is counted as unrated on the page: the count, its rating and its score",
            len(blank) == 1 and blank[0].get("score") in ("", "–", None) and (ex.get("progress") or "").startswith(f"{total - 1} / {total}"),
            f"{ex.get('progress')!r}; " + "; ".join(f"{f.get('fn')}: rating {f.get('rating')!r}, score {f.get('score')!r}, {f.get('band')!r}" for f in blank)[:200])
    ob = opens.get("observation-unusable") or {}
    if ob:
        ok, how = said(ob, "observation")
        add("S14-20", "S14", "An observation that cannot be used: the worksheet still opens, and the page says so",
            ok and ob["step"]["worksheet"] and not ob.get("readError") and not ob.get("errors"),
            how + (f"; errors: {ob.get('errors')[:2]}" if ob.get("errors") else "") + (f"; {ob.get('readError')}" if ob.get("readError") else ""))

    two = made.get("site2") or {}
    sub = opens.get("subset-as-saved") or {}
    if sub and two:
        name = (two.get("before") or {}).get("shown")
        before = ((two.get("before") or {}).get("scenarios") or {}).get(name)
        after = ((sub.get("after") or {}).get("scenarios") or {}).get(name)
        if before and after:
            unrated = [f for f in before["state"]["functions"] if not f.get("rating")]
            diffs = _same_view(before, after)
            add("S15-01", "S15", "A screening with unrated metrics reads after Open as before Save: the count, the index, each row and the report",
                not diffs, "; ".join(diffs[:6]) or f"{before['state'].get('progress')}, index {before['state'].get('index')}")
            still = [f for f in after["state"]["functions"] if not f.get("rating")]
            add("S15-02", "S15", "Each unrated metric is still unrated, with no score, not a lowest rating",
                bool(unrated) and [f["mid"] for f in unrated] == [f["mid"] for f in still] and all(f.get("score") in ("", "–", None) for f in still),
                f"{len(unrated)} unrated before, {len(still)} after: " + ", ".join(str(f.get('fn')) for f in still)[:200])
            add("S15-03", "S15", "No observation appears that the file does not hold", not any(f.get("tag") == "observed" for f in after["state"]["functions"]),
                f"{sum(1 for f in after['state']['functions'] if f.get('tag') == 'observed')} rows tagged observed")
            summ = after.get("csvSummary") or {}
            rated = summ.get("Metrics rated", "")
            add("S15-04", "S15", "The report's file states how many metrics are rated and the coverage",
                "/" in rated and rated.split("/")[0] != rated.split("/")[1] and bool(summ.get("Coverage status")),
                f"Metrics rated {rated}; Overall coverage {summ.get('Overall coverage')}; Coverage status {summ.get('Coverage status')!r}; "
                f"on screen: {after['state'].get('progress')!r}")
            add("S15-05", "S15", "A partly rated file the tool saved opens with nothing to say", not sub.get("dialogs"),
                "; ".join(d["title"] for d in sub.get("dialogs", [])) or "no dialog")
    # ---- what Open says is said once, and nothing a file holds becomes part of the page
    reopens = res.get("reopens") or {}
    once = [k for k in ("override-not-a-rating", "override-unknown-metric", "observation-unusable", "rating-not-a-rating", "index-edited",
                        "evidence-not-text", "row-score-edited", "xs-record-unusable", "row-missing", "names-exchanged", "totals-edited",
                        "left-out-rows", "xs-record-invented") if (opens.get(k) or {}).get("dialogs") and k in reopens]
    if once:
        again = {k: [d["title"] for d in reopens[k].get("dialogs", [])] for k in once}
        quiet = all(not v for v in again.values()) and all(reopens[k]["step"]["worksheet"] for k in once)
        add("S14-23", "S14", "What Open put right or left out is said once: the file it then saved opens with nothing more to say", quiet,
            f"{len(once)} files saved after their dialog and opened again: "
            + ("no dialog" if quiet else "; ".join(f"{k}: {v or 'no worksheet'}" for k, v in again.items() if v or not reopens[k]["step"]["worksheet"]))[:300])
    others = [k for k in ("method-changed", "method-missing", "method-package-changed") if k in opens and k in reopens]
    if others:
        same = {k: bool(opens[k].get("dialogs")) and [d["lines"] for d in opens[k]["dialogs"]] == [d["lines"] for d in reopens[k].get("dialogs", [])] for k in others}
        add("S14-24", "S14", "What a file says of another method is said again when the saved file is opened, in the same words", all(same.values()),
            "; ".join(f"{k}: {'the same lines' if v else 'not the same'}" for k, v in same.items()))
    ie = opens.get("index-edited") or {}
    if ie and "savedIndex" in res:
        got = (ie.get("resaved") or {}).get("index")
        add("S14-25", "S14", "Saved after an edited index, the file holds the index its ratings give", got == res["savedIndex"],
            f"the file as the tool saved it holds {res['savedIndex']!r}, the edited one 0.99, the one saved after Open {got!r}")
    nt = opens.get("evidence-not-text") or {}
    if nt:
        ok, how = said(nt, "not text")
        inj = nt.get("injected") or {}
        add("S14-26", "S14", "An entry that is an object where EASI writes text: nothing of it becomes part of the page, and the page says so",
            ok and inj.get("marked") == 0 and not inj.get("flag") and not nt.get("readError") and not nt.get("errors"),
            f"{inj.get('marked')} elements on the page carried what the file holds"
            + (", and the page ran a handler the file brought; " if inj.get("flag") else "; ") + how
            + (f"; {nt.get('readError')}" if nt.get("readError") else "") + (f"; errors: {nt.get('errors')[:2]}" if nt.get("errors") else ""))
    rs = opens.get("row-score-edited") or {}
    if rs:
        ok, how = said(rs, "score")
        was = (((saved.get("after") or {}).get("scenarios") or {}).get("Existing Conditions") or {}).get("state", {}).get("functions", [])
        now = (((rs.get("after") or {}).get("scenarios") or {}).get("Existing Conditions") or {}).get("state", {}).get("functions", [])
        diffs = [f"{a.get('fn')}: {a.get('score')!r} then {b.get('score')!r}" for a, b in zip(was, now) if a.get("score") != b.get("score")]
        add("S14-27", "S14", "A row's score its rating does not give: the page shows what the rating gives, and says so",
            ok and bool(now) and len(was) == len(now) and not diffs, ("; ".join(diffs[:3]) or f"each of the {len(now)} scores as in the saved file") + "; " + how)
    xr = opens.get("xs-record-unusable") or {}
    if xr:
        ok, how = said(xr, "cross-section record", "changed by hand")
        what = (res.get("variants") or {}).get("xs-record-unusable", "")
        mid, _, name = what[what.rfind("(") + 1:].rstrip(")").partition(" in ")
        fn = lambda rec: next((f for f in ((((rec or {}).get("scenarios") or {}).get(name) or {}).get("state") or {}).get("functions", []) if f.get("mid") == mid), {})
        before, after = fn(one.get("before")), fn(xr.get("after"))
        add("S14-28", "S14", "A cross-section record that cannot be used goes alone: the page says so, and the metric keeps its rating as one changed by hand",
            ok and bool(before.get("rating")) and before.get("rating") == after.get("rating") and str(after.get("evidence") or "").startswith("user-provided"),
            f"{name}: rating {before.get('rating')!r} then {after.get('rating')!r}, evidence {after.get('evidence')!r}; " + how)
    nx = opens.get("names-exchanged") or {}
    if nx:
        ok, how = said(nx, "names or files")
        mine = (((nx.get("after") or {}).get("scenarios") or {}).get("Existing Conditions") or {}).get("csvSha256")
        own = (((saved.get("after") or {}).get("scenarios") or {}).get("Existing Conditions") or {}).get("csvSha256")
        add("S14-29", "S14", "Two rows with their names exchanged: the page says so, and the report's file names each rating as the method does",
            ok and bool(mine) and mine == own, ("the report's file is the saved file's, byte for byte" if mine and mine == own else "the report's file is not the saved file's") + "; " + how)
    csv_of = lambda rec: (((rec.get("after") or {}).get("scenarios") or {}).get("Existing Conditions") or {}).get("csvSha256")
    nxo, mpc = opens.get("names-exchanged-other-package") or {}, opens.get("method-package-changed") or {}
    if nxo and mpc:
        ok, how = said(nxo, "names or files")
        same = bool(csv_of(nxo)) and csv_of(nxo) == csv_of(mpc)
        # said once: saved and opened again it says what the other-package file says, and no more
        back = reopens.get("names-exchanged-other-package")
        once_more = back is None or [d["lines"] for d in back.get("dialogs", [])] == [d["lines"] for d in mpc.get("dialogs", [])]
        add("S14-34", "S14", "The same exchange in a file that names another method package: the page says so, and the report's file names each rating as this EASI does",
            ok and same and once_more,
            ("the report's file is the one of the other-package file with nothing exchanged, byte for byte" if same else "the report's file is not that of the other-package file")
            + ("" if back is None else "; saved and opened again: " + ("the other-package file's own lines" if once_more else "not the same lines")) + "; " + how)
    uf, part = opens.get("unfiled-rows-no-method") or {}, opens.get("subset-as-saved") or {}
    if uf and part:
        ok, how = said(uf, "names or files")
        summ = lambda rec: (((rec.get("after") or {}).get("scenarios") or {}).get("Existing Conditions") or {}).get("csvSummary") or {}
        a, b = summ(uf), summ(part)
        keys = ("Metrics rated", "Overall coverage", "Physical coverage", "Chemical coverage", "Biological coverage", "Coverage status")
        add("S15-08", "S15", "Unrated rows filed under no function, in a file that names no method: every outcome's coverage is counted as in the saved file, and the page says so",
            ok and bool(b) and all(a.get(k) == b.get(k) for k in keys) and b.get("Physical coverage") not in (None, "100%"),
            "the report's file: " + ", ".join(f"{k} {a.get(k)}" for k in keys[:5]) + f"; the saved file's: Physical coverage {b.get('Physical coverage')}; " + how)
    xi = opens.get("xs-record-invented") or {}
    if xi and part:
        ok, how = said(xi, "no cross-section")
        fns = lambda rec: (((rec.get("after") or {}).get("scenarios") or {}).get("Existing Conditions") or {}).get("state", {}).get("functions", [])
        unrated = [f.get("fn") for f in fns(part) if not f.get("rating")]
        now = [f for f in fns(xi) if f.get("fn") in unrated]
        by_hand = bool(now) and len(now) == len(unrated) and all(str(f.get("evidence") or "").startswith("user-provided") for f in now)
        add("S15-09", "S15", "A cross-section record at a site with no cross-section is not shown as one: the page says so, and the ratings read as changed by hand",
            ok and by_hand, "; ".join(f"{f.get('fn')}: {f.get('rating')!r}, {str(f.get('evidence'))[:44]!r}" for f in now)[:330] + "; " + how)
    pu = opens.get("route-unusable") or {}
    if pu:
        told = [n for n in pu.get("notices", []) if n["text"].startswith("Could not load")]
        add("S14-30", "S14", "A file that stops Open part way leaves nothing of itself on the page, and the page says so",
            bool(told) and all(n["onTop"] for n in told) and "page was cleared" in told[0]["text"] and not pu["step"]["worksheet"]
            and pu["step"].get("drawn") == 0 and "Identify" in pu["step"]["head"],
            f"worksheet shown: {pu['step']['worksheet']}; drawn on the map: {pu['step'].get('drawn')}; pane {pu['step']['head']!r}; "
            + ("; ".join(n["text"][:220] for n in pu.get("notices", [])) or "nothing said") + (f"; errors: {pu.get('errors')[:1]}" if pu.get("errors") else ""))
    nd = opens.get("site-not-drawable") or {}
    if nd:
        told = [n for n in nd.get("notices", []) if n["text"].startswith("Could not load")]
        loaded = [n for n in nd.get("notices", []) if n["text"].startswith("Assessment loaded")]
        add("S14-33", "S14", "A site the map cannot draw is refused before anything changes, and the page says why",
            bool(told) and all(n["onTop"] for n in told) and not loaded and not nd["step"]["worksheet"] and nd["step"].get("drawn") == 0,
            f"worksheet shown: {nd['step']['worksheet']}; drawn on the map: {nd['step'].get('drawn')}; pane {nd['step']['head']!r}; "
            + ("; ".join(n["text"][:220] for n in nd.get("notices", [])) or "nothing said"))
    cs = opens.get("cannot-be-shown") or {}
    if cs:
        told = [n for n in cs.get("notices", []) if n["text"].startswith("Could not load")]
        add("S14-31", "S14", "A screening the page could not show is refused before anything changes, and the page says why",
            bool(told) and all(n["onTop"] for n in told) and not cs["step"]["worksheet"] and cs["step"].get("drawn") == 0,
            f"worksheet shown: {cs['step']['worksheet']}; drawn on the map: {cs['step'].get('drawn')}; "
            + ("; ".join(n["text"][:200] for n in told) or "nothing said") + (f"; {cs.get('readError')}" if cs.get("readError") else "")
            + (f"; errors: {cs.get('errors')[:1]}" if cs.get("errors") else ""))
    te = opens.get("totals-edited") or {}
    if te and "savedCount" in res:
        ok, how = said(te, "totals")
        got = (te.get("resaved") or {}).get("computedCount")
        add("S14-32", "S14", "Totals the ratings do not give: the page says so, and Save writes the ratings' own",
            ok and got == res["savedCount"], f"the file as the tool saved it counts {res['savedCount']!r} rated, the edited one 3, the one saved after Open {got!r}; " + how)
    lo = opens.get("left-out-rows") or {}
    if lo:
        ok, how = said(lo, "left out of its count")
        rec = ((lo.get("after") or {}).get("scenarios") or {}).get("Existing Conditions") or {}
        summ = rec.get("csvSummary") or {}
        rated = summ.get("Metrics rated", "")
        add("S15-07", "S15", "Rows marked as left out of the count are counted: the page says so, and the report's file still reads as partly rated",
            ok and "/" in rated and rated.split("/")[0] != rated.split("/")[1] and "Partial" in (summ.get("Coverage status") or ""),
            f"the report's file: Metrics rated {rated}, {summ.get('Coverage status')!r}; on screen {(rec.get('state') or {}).get('progress')!r}; " + how)
    rm = opens.get("row-missing") or {}
    if rm:
        ok, how = said(rm, "no row")
        rec = ((rm.get("after") or {}).get("scenarios") or {}).get("Existing Conditions") or {}
        ex = rec.get("state") or {}
        blank = [f for f in ex.get("functions", []) if not f.get("rating")]
        total = len(ex.get("functions", []))
        rated = (rec.get("csvSummary") or {}).get("Metrics rated", "")
        add("S15-06", "S15", "A screening with a metric's row taken out is counted as partly rated: on the page, in the report's file, and the page says so",
            ok and len(blank) == 1 and (ex.get("progress") or "").startswith(f"{total - 1} / {total}") and rated == f"{total - 1}/{total}",
            f"on screen {ex.get('progress')!r}; the report's file: Metrics rated {rated}, {(rec.get('csvSummary') or {}).get('Coverage status')!r}; unrated: "
            + ", ".join(str(f.get("fn")) for f in blank)[:120] + "; " + how)
    off = res.get("offline") or {}
    if off:
        told = [n for n in off.get("notices", []) if n["text"].startswith("Could not load")]
        add("OFF-01", "S14", "With the data host out of reach, Open says where it can be seen that the file could not be loaded, and shows no worksheet",
            bool(told) and all(n["onTop"] for n in told) and not off["step"]["worksheet"],
            "; ".join(f"{n['text'][:160]!r} on top: {n['onTop']}" for n in off.get("notices", [])) or "nothing said")
    return out


async def run(args) -> int:
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    res: dict = {"url": args.url, "when": time.strftime("%Y-%m-%d %H:%M:%S"), "made": {}, "opens": {}}
    files: dict = {}
    if args.files:
        src = Path(args.files).resolve()
        earlier = json.loads((src / "probe.json").read_text(encoding="utf-8"))
        res["made"] = earlier.get("made") or {}
        res["madeBy"] = earlier.get("madeBy") or {"url": earlier.get("url"), "when": earlier.get("when")}
        if src == out:
            # a run in parts: what the earlier parts opened is kept
            res["opens"] = earlier.get("opens") or {}
            for key in ("offline", "browser", "reopens"):
                if earlier.get(key):
                    res[key] = earlier[key]
        for name in ("as-saved.json", "subset-as-saved.json"):
            if (src / name).exists() and src != out:
                shutil.copyfile(src / name, out / name)
    else:
        async with Browser(out / "downloads") as cdp:
            res["browser"] = cdp.browser
            res["made"]["site1"] = await screen(cdp, args.url, args.screen, out, "as-saved", alternative=True)
        if args.screen2:
            async with Browser(out / "downloads") as cdp:
                try:
                    res["made"]["site2"] = await screen(cdp, args.url, args.screen2, out, "subset-as-saved", alternative=False)
                except RuntimeError as err:
                    res["made"]["site2Error"] = str(err)[:600]
                    print(f"subset-as-saved: {err}", flush=True)
    first = out / "as-saved.json"
    saved = json.loads(first.read_text(encoding="utf-8"))
    res["savedMethod"] = (saved.get("toolData") or {}).get("method")
    res["savedIndex"] = (((saved.get("toolData") or {}).get("screening") or {}).get("report") or {}).get("ecosystemConditionIndex")
    res["savedCount"] = (((saved.get("toolData") or {}).get("screening") or {}).get("report") or {}).get("computedCount")
    files["as-saved"] = first
    second = out / "subset-as-saved.json"
    v = variants(saved, json.loads(second.read_text(encoding="utf-8")) if second.exists() else None)
    res["variants"] = v["what"]
    for name, body in v["files"].items():
        path = out / f"{name}.json"
        path.write_text(json.dumps(body, ensure_ascii=False, separators=(",", ":")), encoding="utf-8", newline="\n")
        files[name] = path
    if (out / "subset-as-saved.json").exists():
        files["subset-as-saved"] = out / "subset-as-saved.json"
    only = set(args.only.split(",")) if args.only else None

    def keep() -> None:
        # after each file: a run that is stopped keeps what it has read (``--files`` with the same folder goes on)
        (out / "probe.json").write_text(json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8", newline="\n")

    # the saved file first, in a browser that has nothing cached; the others on new pages of a second one
    if only is None or "as-saved" in only:
        async with Browser(out / "downloads") as cdp:
            res.setdefault("browser", cdp.browser)
            res["opens"]["as-saved"] = await open_file(cdp, args.url, files["as-saved"], out, "as-saved")
            keep()
    async with Browser(out / "downloads") as cdp:
        res.setdefault("browser", cdp.browser)
        for name, path in files.items():
            if name == "as-saved" or (only is not None and name not in only):
                continue
            try:
                res["opens"][name] = await open_file(cdp, args.url, path, out, name)
            except RuntimeError as err:
                res["opens"][name] = {"file": path.name, "probeError": str(err)[:600], "dialogs": [], "notices": [], "step": {"worksheet": False, "head": ""}}
                print(f"{name}: {err}", flush=True)
            keep()
    # each file Save wrote after a dialog, opened once more
    again = [name for name in files if (out / f"{name}.resaved.json").exists() and (only is None or name in only) and (res["opens"].get(name) or {}).get("dialogs")]
    if again and not args.no_reopen:
        async with Browser(out / "downloads") as cdp:
            for name in again:
                try:
                    res.setdefault("reopens", {})[name] = await open_file(cdp, args.url, out / f"{name}.resaved.json", out, f"{name}.reopened", read=False, resave=False)
                except RuntimeError as err:
                    res.setdefault("reopens", {})[name] = {"probeError": str(err)[:600], "dialogs": [], "notices": [], "step": {"worksheet": False, "head": ""}}
                    print(f"{name} (saved, opened again): {err}", flush=True)
                keep()
    if args.offline:
        async with Browser(out / "downloads", blocked=["huggingface.co", "*.huggingface.co", "*.hf.co"]) as cdp:
            try:
                res["offline"] = await open_file(cdp, args.url, files["as-saved"], out, "offline", read=False, resave=False)
            except RuntimeError as err:
                res["offline"] = {"probeError": str(err)[:600], "dialogs": [], "notices": [], "step": {"worksheet": False, "head": ""}}
    res["checks"] = checks(res)
    (out / "probe.json").write_text(json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8", newline="\n")
    passed = sum(1 for c in res["checks"] if c["passed"])
    for c in res["checks"]:
        print(f"{'pass' if c['passed'] else 'FAIL'}  {c['id']}  {c['what']}  [{c['detail'][:160]}]", flush=True)
    print(f"{passed} of {len(res['checks'])} checks passed; results in {out}", flush=True)
    return 0 if passed == len(res["checks"]) else 1


def _where(text: str) -> tuple:
    lat, lon, zoom = text.split(",")
    return float(lat), float(lon), int(zoom)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--url", default=LIVE, help="the app's address (default: the published one)")
    ap.add_argument("--out", default=str(HERE / "dist" / "easi-reopen"))
    ap.add_argument("--screen", type=_where, default=(43.68913, -72.255669, 16), help="LAT,LON,ZOOM of the first site (clicked at that point)")
    ap.add_argument("--screen2", type=_where, default=None, help="LAT,LON,ZOOM of a second site (the stream line nearest the middle is clicked)")
    ap.add_argument("--files", default="", help="a folder of an earlier run: its saved files and readings, with no new screening")
    ap.add_argument("--only", default="", help="open only these files (names without .json, comma separated)")
    ap.add_argument("--offline", action="store_true", help="also open the saved file with the data host out of reach")
    ap.add_argument("--no-reopen", action="store_true", help="do not open the files Save wrote a second time")
    sys.exit(asyncio.run(run(ap.parse_args())))
