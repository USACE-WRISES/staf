"""A saved DEEP file reopened in the web app, driven in a browser (River Suite stream checks S16, S17).

What a person does, in headless Edge, against the app at ``--url`` (the published one by default):

1. ``--site LAT,LON,ZOOM`` picks and delineates a public test site with the app's own Identify and
   Delineate, and takes the assessment Basin adopts for it. On the Assessment step it enters a value for
   every metric the desktop data did not fill, marks one metric not applicable, writes a note, adds a
   scenario with two values changed, reads the worksheet and the report of each scenario, and presses
   Save. With ``--partial REF`` and ``--draft REF`` it then chooses those versions through Basin's Change
   (a version that covers fewer than 20 functions, and a Draft), enters their values and saves each.
   ``--files DIR`` takes the files and the readings of an earlier run in their place.
2. From the saved files it writes files no tool writes: a reference curve changed, the same with the
   bundle's digest worked out again, the version named as another one, as one the library does not list,
   the assessment of another region under this one's record, files from before the shared format, a
   value with a unit written into it, values that are no numbers, a curve set the metric does not have,
   an entry for a metric the assessment does not hold, a note that is no text, the file's record of its
   digest edited, a metric's unit changed, a value far outside its curve, a partial assessment that
   states full coverage, functions taken out of a complete one, the metrics not scored taken off the
   list, a Draft marked Final, a Draft with its status taken out, a Draft named as a version the library
   does not list, an assessment of the file's own that the library does not publish, a desktop value
   its assessor emptied, the file's record of its assessment taken out, the file written out again by
   another program (every value the same, whole numbers written without their decimal point), and
   metrics marked not applicable by something that is neither true nor false.
3. It opens every file through the header's Open on a new page, records each notice and dialog the page
   raised and whether a person could see it (the element on top at its place), reads the worksheet and
   the report again, and presses Save once more.
4. It opens each file that Save wrote after a dialog: what Open put right or left out is said once.
5. ``--offline`` opens the saved file, and the one with a curve changed, in a browser that cannot reach
   the data host (the library cannot be read).
6. ``--race LAT,LON,ZOOM`` opens the Draft's file while the page is still looking up the assessments of
   a site of its own that only a Draft covers (Draft turned on in the legend; the lookup's last read is
   held back until the file's notice is up, then let go). Use the Draft must open the file.

The readings are held to the two checks' expected results: only what the published assessment supports
is scored, a changed basis is said where it is seen or the file is refused, a partial result shows its
coverage and its range, and no file makes a Draft read as more than a Draft. Writes ``probe.json``, the
files, the reports and screenshots into ``--out`` (default ``dist/deep-reopen``, ignored by git).

    .venv\\Scripts\\python apps/staf-web/parity/deep_reopen_probe.py [--url URL] [--out DIR]
        [--site 43.68913,-72.255669,16] [--partial northeastern-highlands@v1]
        [--draft northeastern-highlands@v5] [--files DIR] [--only NAMES] [--offline]
        [--race 44.9512,-68.6436,16] [--port N]
"""
from __future__ import annotations

import argparse
import asyncio
import copy
import csv
import hashlib
import io
import json
import shutil
import sys
import time
import urllib.parse
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import easi_reopen_probe as ep  # noqa: E402
from capture import BASIN_JS, CLICK_JS, CLOSE_JS, IDLE_JS, PICK_JS, STREAMS_JS, VIEW_JS  # noqa: E402
from easi_reopen_probe import Browser, Cdp, download, sha256, shot  # noqa: E402

HERE = Path(__file__).resolve().parents[1]
REPO = HERE.parents[1]
LIVE = "https://usace-wrises.github.io/staf/app"
TOOL = "deep"

# the worksheet's text once the desktop values are in (null while they are being computed)
SHEET_JS = """(() => {
  const html = document.documentElement;
  if (html.classList.contains('shiny-busy')) return null;
  if (document.getElementById('shiny-notification-deep_compute')) return null;
  const ws = document.getElementById('deep-worksheet');
  const text = ws ? ws.innerText.trim() : '';
  return text ? text.length + ':' + text.slice(0, 160) : '';
})()"""

# the worksheet as a person reads it: the assessment's line, the scenario, the rail, and each function
STATE_JS = """(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="deep"]');
  const flat = (e) => (e ? e.innerText.replace(/\\s+/g, ' ').trim() : null);
  const q = (s) => sec.querySelector(s);
  const rail = document.getElementById('deep-rollup_rail');
  const bars = {};
  if (rail) rail.querySelectorAll('.easi-bar-row').forEach((b) => { bars[flat(b.querySelector('.easi-bar-label'))] = flat(b.querySelector('.easi-bar-val')); });
  const chips = {};
  if (rail) rail.querySelectorAll('.sfari-cat-chip').forEach((c) => { chips[flat(c.querySelector('.lab'))] = flat(c.querySelector('.val')); });
  const line = q('.deep-ws-assess');
  const out = {
    line: line ? { name: flat(line.querySelector('.deep-ws-name')), version: flat(line.querySelector('.deep-ws-ver')),
      status: line.getAttribute('data-status'), pill: flat(line.querySelector('.deep-card-badge')) } : null,
    scenario: flat(q('.staf-scen-name')),
    scenarios: [...sec.querySelectorAll('.staf-scen-item')].map((e) => ({ id: e.getAttribute('data-sc-id'),
      name: flat(e.querySelector('.staf-scen-item-name')), active: e.classList.contains('active') })),
    index: rail ? flat(rail.querySelector('.sfari-eci')) : null, indexLabel: rail ? flat(rail.querySelector('.sfari-eci-lbl')) : null,
    notes: rail ? [...rail.querySelectorAll('.sfari-coverage-note')].map(flat) : [],
    bars, chips, progress: rail ? flat(rail.querySelector('.sfari-progress')) : null, delta: flat(q('.staf-scen-delta')),
    reportPrimary: rail ? !!rail.querySelector('.sfari-rollup-report.primary') : null, functions: [] };
  const n = sec.querySelectorAll('.sfari-nav-fn').length;
  for (let i = 0; i < n; i++) {
    sec.querySelector('.sfari-nav-fn[data-idx="' + i + '"]').click();
    for (let k = 0; k < 60; k++) {
      await wait(50);
      const a = sec.querySelector('.sfari-nav-fn.active');
      if (a && a.getAttribute('data-idx') === String(i)) break;
    }
    await wait(90);
    const item = sec.querySelector('.sfari-nav-fn[data-idx="' + i + '"]');
    const dot = item.querySelector('.sfari-nav-dot');
    const panel = document.getElementById('deep-fn_panel');
    const fn = { i, name: flat(item), unassessed: item.classList.contains('unassessed'), dot: dot ? dot.style.background : '',
      head: flat(panel.querySelector('.sfari-fn-name')), eyebrow: flat(panel.querySelector('.sfari-fn-eyebrow')),
      lead: flat(panel.querySelector('.deep-fn-lead')), count: flat(panel.querySelector('.sfari-sec-count')),
      score: flat(panel.querySelector('.deep-fscore-num')), band: flat(panel.querySelector('.deep-fscore-band')),
      withheld: [...panel.querySelectorAll('.deep-metric-withheld .staf-metric-name')].map(flat), metrics: [] };
    panel.querySelectorAll('.deep-metric[data-metric]').forEach((row) => {
      const input = row.querySelector('input.deep-metric-input');
      const sel = row.querySelector('select.deep-stratum-select');
      const na = row.querySelector('input.deep-na');
      const note = row.querySelector('textarea.staf-metric-note');
      const warn = row.querySelector('.deep-domain-warn');
      fn.metrics.push({ mid: row.getAttribute('data-metric'), name: flat(row.querySelector('.staf-metric-name')),
        value: input ? input.value : null, locked: input ? input.disabled : null, unit: flat(row.querySelector('.deep-unit')),
        index: flat(row.querySelector('.deep-metric-index')), desktop: !!row.querySelector('.deep-desktop-tag'),
        warn: warn && !warn.hidden ? flat(warn) : '', na: na ? na.checked : null, note: note ? note.value : null,
        set: sel ? sel.value : null, sets: sel ? [...sel.options].map((o) => o.textContent.trim()) : [],
        photos: row.querySelectorAll('.sfari-thumb-wrap').length, refOnly: row.hasAttribute('data-ref-only') });
    });
    out.functions.push(fn);
  }
  if (n) sec.querySelector('.sfari-nav-fn[data-idx="0"]').click();
  await wait(250);
  return JSON.stringify(out);
})()"""

# a value typed into every metric that has none: a point of its own curve's range, the same each run
FILL_JS = """(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="deep"]');
  const n = sec.querySelectorAll('.sfari-nav-fn').length;
  const made = [];
  const fracs = [0.35, 0.6, 0.8, 0.15];
  let k = 0, naDone = null, noteDone = null;
  for (let i = 0; i < n; i++) {
    sec.querySelector('.sfari-nav-fn[data-idx="' + i + '"]').click();
    for (let t = 0; t < 60; t++) {
      await wait(50);
      const a = sec.querySelector('.sfari-nav-fn.active');
      if (a && a.getAttribute('data-idx') === String(i)) break;
    }
    await wait(120);
    const rows = [...document.getElementById('deep-fn_panel').querySelectorAll('.deep-metric[data-metric]')];
    for (const row of rows) {
      const input = row.querySelector('input.deep-metric-input');
      if (!input || input.disabled || input.value !== '') continue;
      let pts = [];
      try { pts = JSON.parse(row.getAttribute('data-points') || '[]'); } catch (e) { pts = []; }
      const xs = pts.map((p) => Number(p.x)).filter((x) => Number.isFinite(x));
      if (!xs.length) continue;
      const lo = Math.min(...xs), hi = Math.max(...xs);
      const x = Number((lo + (hi - lo) * fracs[k++ % fracs.length]).toPrecision(4));
      input.value = String(x);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      made.push({ mid: row.getAttribute('data-metric'), value: x });
      await wait(40);
    }
    // one metric marked not applicable (in a function that keeps another), one note written
    if (!naDone && rows.length >= 2) {
      const box = rows[1].querySelector('input.deep-na');
      if (box && !box.checked) { box.click(); naDone = rows[1].getAttribute('data-metric'); await wait(150); }
    }
    if (!noteDone && rows.length) {
      const note = rows[0].querySelector('textarea.staf-metric-note');
      if (note) {
        note.value = 'Measured at the downstream riffle.';
        note.dispatchEvent(new Event('input', { bubbles: true }));
        noteDone = rows[0].getAttribute('data-metric');
        await wait(600);
      }
    }
  }
  if (n) sec.querySelector('.sfari-nav-fn[data-idx="0"]').click();
  await wait(400);
  return JSON.stringify({ made, na: naDone, note: noteDone });
})()"""

# the shown function's first unlocked value changed to the far end of its curve
CHANGE_JS = """(async (idx) => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="deep"]');
  const item = sec.querySelector('.sfari-nav-fn[data-idx="' + idx + '"]');
  if (!item) return null;
  item.click();
  await wait(500);
  for (const row of document.getElementById('deep-fn_panel').querySelectorAll('.deep-metric[data-metric]')) {
    const input = row.querySelector('input.deep-metric-input');
    if (!input || input.disabled) continue;
    let pts = [];
    try { pts = JSON.parse(row.getAttribute('data-points') || '[]'); } catch (e) { pts = []; }
    const xs = pts.map((p) => Number(p.x)).filter((x) => Number.isFinite(x));
    if (xs.length < 2) continue;
    const from = input.value;
    const lo = Math.min(...xs), hi = Math.max(...xs);
    const to = Number((Math.abs(Number(from) - hi) < Math.abs(Number(from) - lo) ? lo + (hi - lo) * 0.1 : lo + (hi - lo) * 0.9).toPrecision(4));
    input.value = String(to);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await wait(500);
    return JSON.stringify({ mid: row.getAttribute('data-metric'), from, to });
  }
  return null;
})"""

ADD_SCENARIO_JS = ep.ADD_SCENARIO_JS.replace('data-staf-tool="easi"', 'data-staf-tool="deep"').replace("easi-staf_sc_", "deep-staf_sc_")
SWITCH_JS = ep.SWITCH_JS.replace('data-staf-tool="easi"', 'data-staf-tool="deep"')
OPEN_REPORT_JS = ep.OPEN_REPORT_JS.replace('data-staf-tool="easi"', 'data-staf-tool="deep"')

STEP_JS = """(() => {
  const sec = document.querySelector('.staf-section[data-staf-tool="deep"]');
  const head = sec.querySelector('.easi-leftpane .easi-pane-head');
  const ws = document.getElementById('deep-worksheet');
  const pane = document.getElementById('deep-assess_pane');
  const drawn = sec.querySelectorAll('.leaflet-overlay-pane path, .leaflet-marker-pane img').length;
  return JSON.stringify({ head: head ? head.textContent.replace(/\\s+/g, ' ').trim() : '', worksheet: !!(ws && ws.innerText.trim()), drawn,
    pane: pane ? pane.innerText.replace(/\\s+/g, ' ').trim() : '' });
})()"""

# Basin's Change: the version ``ref`` chosen on its card
CHOOSE_JS = """(async (ref) => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const link = document.getElementById('deep-change_assessment');
  if (!link) return 'no Change';
  link.click();
  let sel = null, at = -1;
  for (let i = 0; i < 80 && !sel; i++) {
    await wait(100);
    document.querySelectorAll('.modal.show select[id^="deep-assess_ver_"]').forEach((s) => {
      if ([...s.options].some((o) => o.value === ref)) { sel = s; at = Number(s.id.split('_').pop()); }
    });
  }
  if (!sel) return 'the version is not offered';
  sel.value = ref;
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  await wait(200);
  document.getElementById('deep-assess_pick_' + at).click();
  await wait(1500);
  return 'chosen';
})"""


CLICK_LINE_JS = ep.CLICK_LINE_JS.replace('data-staf-tool="easi"', 'data-staf-tool="deep"')

# Draft turned on in the map legend's key (the page then takes a Draft that covers a site by itself)
DRAFT_ON_JS = """(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="deep"]');
  let row = null;
  for (let i = 0; i < 100 && !row; i++) { await wait(100); row = sec.querySelector('.deep-reg-row[data-status="draft"]'); }
  if (!row) return 'no Draft row in the legend';
  if (row.classList.contains('is-off')) row.click();
  await wait(400);
  row = sec.querySelector('.deep-reg-row[data-status="draft"]');
  return row && !row.classList.contains('is-off') ? 'on' : 'still off';
})()"""


async def race(cdp: Cdp, url: str, where: tuple, path: Path, out: Path) -> dict:
    """The Draft's file opened while the page looks up the assessments of a site only a Draft covers."""
    lat, lon, zoom = where
    await start(cdp, url)
    res: dict = {"where": [lat, lon, zoom], "file": path.name, "build": json.loads(await cdp.js(ep.BUILD_JS))}
    res["legend"] = await cdp.js(DRAFT_ON_JS)
    if not await cdp.js(f"{VIEW_JS}({lat}, {lon}, {zoom})"):
        raise RuntimeError("could not find the map")
    last, same, end = None, 0, time.monotonic() + 180
    while time.monotonic() < end and same < 3:
        await asyncio.sleep(1.0)
        count = await cdp.js(STREAMS_JS)
        same = same + 1 if count == last and count is not None and count > 0 else 0
        last = count
    await asyncio.sleep(1.0)
    clicked = await cdp.js(CLICK_LINE_JS)
    if not clicked:
        raise RuntimeError("could not click a stream")
    res["clicked"] = json.loads(clicked)
    last, same, end = None, 0, time.monotonic() + 180
    await asyncio.sleep(1.0)
    while time.monotonic() < end and same < 3:
        await asyncio.sleep(1.0)
        text = await cdp.js(PICK_JS)
        same = same + 1 if text is not None and text == last else 0
        last = text
    res["pick"] = last
    # every bundle but the opened file's own is held at the door: the page's lookup of its site waits on one
    own = json.loads(path.read_text(encoding="utf-8"))["toolData"]["assessment"].get("assessmentId", "")
    # (the data host serves a bundle as library/<id>-v<N>-<digest>.deep.<hash>.json.gz)
    await cdp.call("Fetch.enable", patterns=[{"urlPattern": "*library/*.deep.*", "requestStage": "Request"}])
    mark = len(cdp.events)
    held: list = []

    async def sort_requests() -> None:
        nonlocal mark
        for e in cdp.events[mark:]:
            if e.get("method") != "Fetch.requestPaused":
                continue
            rid, u = e["params"]["requestId"], e["params"]["request"]["url"]
            if own and own in u:
                await cdp.call("Fetch.continueRequest", requestId=rid)
            elif rid not in [h[0] for h in held]:
                held.append((rid, u))
        mark = len(cdp.events)

    await cdp.js("document.getElementById('deep-delineate').click()")
    head, end = None, time.monotonic() + 600
    while time.monotonic() < end and (head is None or not held):
        await asyncio.sleep(1.0)
        head = await cdp.js(BASIN_JS)
        await sort_requests()
        if head and head.startswith("error"):
            raise RuntimeError(f"the site was not delineated: {head}")
        if head and time.monotonic() > end - 560 and not held:
            break                                   # Basin has stood for a while and nothing was asked for
    res["basin"] = head
    res["held"] = [u.split("?")[0].rsplit("/", 1)[-1] for _, u in held]
    res["paneBefore"] = json.loads(await cdp.js(STEP_JS))["pane"]
    print(f"race: Basin {head!r}; the page's lookup waits on {res['held']}; pane {res['paneBefore'][:90]!r}", flush=True)
    if not held:
        res["said"] = "the page's lookup asked for no assessment (the site is not one only a Draft covers, or Draft is off)"
        await cdp.call("Fetch.disable")
        return res
    # the file opened while that lookup waits
    doc = await cdp.call("DOM.getDocument", depth=0)
    node = await cdp.call("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector="#deep-load_session")
    await cdp.call("DOM.setFileInputFiles", files=[str(path.resolve())], nodeId=node["nodeId"])
    first = None
    for _ in range(120):
        await asyncio.sleep(0.5)
        await sort_requests()
        first = json.loads(await cdp.js(ep.DIALOG_JS) or "null")
        if first and first.get("title") == "Open this file?" and "askedFirst" not in res:
            # the page holds a site that is not saved, so Open asks before it replaces it: a person who
            # means to open the file says so, and what the file's own notice is comes next
            res["askedFirst"] = first
            await cdp.js("document.getElementById('deep-confirm_open').click()")
            await asyncio.sleep(1.0)
            first = None
            continue
        if first:
            break
    res["noticeOfFile"] = first
    await shot(cdp, out / "race.notice-1.png")
    # the page's lookup let go
    for rid, _ in held:
        try:
            await cdp.call("Fetch.continueRequest", requestId=rid)
        except RuntimeError:
            pass
    await cdp.call("Fetch.disable")
    await asyncio.sleep(4.0)
    second = json.loads(await cdp.js(ep.DIALOG_JS) or "null")
    res["noticeAfterLookup"] = second
    await shot(cdp, out / "race.notice-2.png")
    if second and second.get("title") == "Draft assessment":
        await cdp.js("document.getElementById('deep-draft_accept').click()")
    await asyncio.sleep(2.0)
    await cdp.js(CLOSE_JS)
    await settle(cdp, least=6.0, most=120.0)
    res["step"] = json.loads(await cdp.js(STEP_JS))
    st = json.loads(await cdp.js(STATE_JS)) if res["step"]["worksheet"] else {}
    res["line"] = st.get("line")
    res["notices"] = json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())"))
    res["errors"] = cdp.errors()
    await shot(cdp, out / "race.after.png")
    name = lambda d: " ".join((d or {}).get("text", "").split())[:120]
    print(f"race: file's notice {name(first)!r}; after the lookup {name(second)!r}; then step {res['step']['head']!r}, "
          f"worksheet {res['step']['worksheet']}, line {res['line']}, pane {res['step']['pane'][:80]!r}", flush=True)
    return res


def content_digest(bundle: dict) -> str:
    """The library's digest of a bundle's analytical content (its metrics with their curves, and the
    region's code), as the publisher works it out."""
    region = bundle.get("region") or (bundle.get("library") or {}).get("region") or {}
    code = region.get("code") if isinstance(region, dict) else None
    canon = json.dumps({"metricsByFunction": bundle.get("metricsByFunction") or [], "regionCode": "" if code is None else str(code)},
                       sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return "sha256:" + hashlib.sha256(canon.encode("utf-8")).hexdigest()


async def start(cdp: Cdp, url: str) -> None:
    """The DEEP page, loaded and at rest, with the watcher in it."""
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
    await cdp.js(ep.WATCH_JS)


async def settle(cdp: Cdp, least: float = 4.0, most: float = 300.0) -> str | None:
    """The worksheet's text once it has stood still for three seconds with the desktop values in."""
    last, same, t0 = None, 0, time.monotonic()
    while time.monotonic() - t0 < most:
        await asyncio.sleep(0.5)
        text = await cdp.js(SHEET_JS)
        same = same + 1 if text == last and text is not None else 0
        last = text
        if same >= 6 and time.monotonic() - t0 >= least:
            break
    return last


def _summary(text: str) -> dict:
    """The report CSV's heading: its label and value pairs, down to the first blank line."""
    out: dict = {}
    for row in csv.reader(io.StringIO(text)):
        if not row:
            break
        if len(row) >= 2:
            out[row[0]] = row[1]
    return out


def _tail(text: str) -> dict:
    """The report CSV's closing pairs: the outcomes, the index, the claim and the coverage."""
    out: dict = {}
    for row in csv.reader(io.StringIO(text)):
        if len(row) == 2 and row[0] in ("Physical", "Chemical", "Biological", "Ecosystem Condition Index", "Condition claim", "STAF function coverage"):
            out[row[0]] = row[1]
    return out


def _workbook(data: bytes) -> dict:
    """What the completed workbook says of the index: its sheets, and every row that names the index,
    a claim, a status or the coverage (the cached values a spreadsheet shows on opening)."""
    try:
        import openpyxl
    except ImportError:
        return {"error": "openpyxl is not installed"}
    try:
        wb = openpyxl.load_workbook(io.BytesIO(data), data_only=True)
    except Exception as err:  # noqa: BLE001 - a workbook that cannot be read is what is recorded
        return {"error": str(err)[:200]}
    rows: list = []
    for ws in wb.worksheets:
        for row in ws.iter_rows(values_only=True):
            cells = [c for c in row if c is not None and c != ""]
            text = " | ".join(str(c) for c in cells)
            if cells and any(w in text for w in ("Ecosystem Condition Index", "Condition claim", "Assessment status", "function coverage", "functions not assessed",
                                                 "score so far")):
                rows.append(f"{ws.title}: {text[:260]}")
    return {"sheets": wb.sheetnames, "rows": rows[:40]}


async def read_scenarios(cdp: Cdp, out: Path, stem: str, report: bool = True, pdf: bool = False, workbook: bool = False) -> dict:
    """Each scenario shown in turn: the worksheet as read, and the report's text, CSV and GeoJSON."""
    first = json.loads(await cdp.js(STATE_JS))
    shown = first["scenario"]
    ids = [s["id"] for s in first["scenarios"]] or [None]
    res = {"shown": shown, "order": [s["name"] for s in first["scenarios"]], "scenarios": {}}
    for sid in ids:
        if sid is not None:
            await cdp.js(f"{SWITCH_JS}({json.dumps(sid)})")
        st = json.loads(await cdp.js(STATE_JS))
        rec: dict = {"id": sid, "state": st}
        if report:
            if await cdp.js(OPEN_REPORT_JS):
                d = json.loads(await cdp.js(ep.DIALOG_JS) or "null") or {}
                rec["reportTitle"] = d.get("title", "")
                rec["reportText"] = d.get("text", "")
                rec["reportPill"] = await cdp.js("(() => { const p = document.querySelector('.modal.show .deep-report-pill'); return p ? p.textContent.trim() : null; })()")
                (out / f"{stem}.{sid or 'only'}.report.txt").write_text(rec["reportText"], encoding="utf-8", newline="\n")
                got = await download(cdp, "deep-dl_csv")
                if "bytes" in got:
                    text = got["bytes"].decode("utf-8-sig")
                    rec["csvSha256"] = sha256(got["bytes"])
                    rec["csvName"] = got["filename"]
                    rec["csvSummary"] = _summary(text)
                    rec["csvTail"] = _tail(text)
                    (out / f"{stem}.{sid or 'only'}.report.csv").write_bytes(got["bytes"])
                else:
                    rec["csvError"] = got.get("error")
                got = await download(cdp, "deep-dl_geojson")
                if "bytes" in got:
                    rec["geojsonSha256"] = sha256(got["bytes"])
                    try:
                        feats = json.loads(got["bytes"].decode("utf-8")).get("features") or []
                        props = dict((feats[-1] if feats else {}).get("properties") or {})
                        rec["geojson"] = {k: props.get(k) for k in ("assessment", "assessment_version", "lifecycle_status", "content_digest",
                                                                    "ecosystem_condition_index", "ecosystem_condition_index_bounds",
                                                                    "condition_claim", "staf_function_coverage")}
                    except ValueError:
                        rec["geojson"] = None
                    (out / f"{stem}.{sid or 'only'}.report.geojson").write_bytes(got["bytes"])
                else:
                    rec["geojsonError"] = got.get("error")
                if workbook and sid == ids[0]:
                    got = await download(cdp, "deep-dl_calc_filled")
                    if "bytes" in got:
                        rec["workbookName"] = got["filename"]
                        rec["workbook"] = _workbook(got["bytes"])
                        (out / f"{stem}.workbook.xlsx").write_bytes(got["bytes"])
                    else:
                        rec["workbookError"] = got.get("error")
                if pdf:
                    got = await download(cdp, "deep-dl_pdf")
                    if "bytes" in got:
                        rec["pdfName"] = got["filename"]
                        rec["pdfBytes"] = len(got["bytes"])
                        (out / f"{stem}.{sid or 'only'}.report.pdf").write_bytes(got["bytes"])
                    else:
                        rec["pdfError"] = got.get("error")
                await cdp.js(CLOSE_JS)
            else:
                rec["reportError"] = "the report did not open"
        res["scenarios"][st["scenario"] or "only"] = rec
    back = next((s["id"] for s in first["scenarios"] if s["name"] == shown), None)
    if back is not None:
        await cdp.js(f"{SWITCH_JS}({json.dumps(back)})")
    return res


async def accept_draft(cdp: Cdp, out: Path, stem: str) -> dict | None:
    """A Draft's notice, if one is up: what it says, then Use the Draft."""
    d = json.loads(await cdp.js(ep.DIALOG_JS) or "null")
    if not d or d.get("title") != "Draft assessment":
        return None
    await shot(cdp, out / f"{stem}.draft-notice.png")
    await cdp.js("document.getElementById('deep-draft_accept').click()")
    for _ in range(60):
        await asyncio.sleep(0.1)
        if not await cdp.js("!!document.querySelector('.modal.show')"):
            break
    await asyncio.sleep(0.6)
    return d


async def enter_and_save(cdp: Cdp, out: Path, stem: str, alternative: bool, pdf: bool) -> dict:
    """On the Assessment step: every value entered, the worksheet and report read, the file saved."""
    res: dict = {}
    await cdp.js("document.getElementById('deep-to_measure').click()")
    text = await settle(cdp, least=8.0, most=600.0)
    if not text:
        raise RuntimeError(f"{stem}: the worksheet did not show")
    res["filled"] = json.loads(await cdp.js(FILL_JS))
    await asyncio.sleep(1.0)
    print(f"{stem}: entered {len(res['filled']['made'])} values, N/A {res['filled']['na']}, note {res['filled']['note']}", flush=True)
    if alternative:
        res["added"] = await cdp.js(f"{ADD_SCENARIO_JS}({json.dumps('Restored reach')})")
        res["changed"] = [json.loads(x) for x in [await cdp.js(f"{CHANGE_JS}({i})") for i in (0, 9)] if x]
        print(f"{stem}: scenario {res['added']!r}, values changed {res['changed']}", flush=True)
    await shot(cdp, out / f"{stem}.entered.png")
    res["before"] = await read_scenarios(cdp, out, f"{stem}.before", pdf=pdf)
    got = await download(cdp, "deep-save_session")
    if "bytes" not in got:
        raise RuntimeError(f"{stem}: Save made no file: {got}")
    (out / f"{stem}.json").write_bytes(got["bytes"])
    res["file"] = {"name": f"{stem}.json", "savedAs": got["filename"], "bytes": len(got["bytes"]), "sha256": sha256(got["bytes"])}
    print(f"{stem}: saved {len(got['bytes'])} bytes as {got['filename']!r}", flush=True)
    return res


async def choose(cdp: Cdp, ref: str, out: Path, stem: str) -> dict:
    """Back on Basin: the version ``ref`` chosen through Change (a Draft through its notice)."""
    await cdp.js("(() => { const a = document.querySelector('#deep-worksheet [data-step=\"basin\"]'); if (a) a.click(); })()")
    for _ in range(60):
        await asyncio.sleep(0.25)
        if await cdp.js("!!document.getElementById('deep-change_assessment')"):
            break
    await asyncio.sleep(0.5)
    res: dict = {"ref": ref, "said": await cdp.js(f"{CHOOSE_JS}({json.dumps(ref)})")}
    res["draftNotice"] = await accept_draft(cdp, out, stem)
    await asyncio.sleep(1.0)
    await cdp.js(CLOSE_JS)
    res["step"] = json.loads(await cdp.js(STEP_JS))
    print(f"{stem}: Change says {res['said']!r}; Basin shows {res['step']['pane'][:110]!r}", flush=True)
    return res


async def make(cdp: Cdp, url: str, args, out: Path) -> dict:
    """A site picked and delineated as a person does it, and its assessments entered and saved."""
    lat, lon, zoom = args.site
    await start(cdp, url)
    res: dict = {"where": [lat, lon, zoom], "build": json.loads(await cdp.js(ep.BUILD_JS))}
    if not await cdp.js(f"{VIEW_JS}({lat}, {lon}, {zoom})"):
        raise RuntimeError("could not find the map")
    last, same, end = None, 0, time.monotonic() + 180
    while time.monotonic() < end and same < 3:
        await asyncio.sleep(1.0)
        count = await cdp.js(STREAMS_JS)
        same = same + 1 if count == last and count is not None and count >= 0 else 0
        last = count
    await asyncio.sleep(1.0)
    if not await cdp.js(f"{CLICK_JS}({lat}, {lon})"):
        raise RuntimeError("could not click a stream")
    last, same, end = None, 0, time.monotonic() + 180
    await asyncio.sleep(1.0)
    while time.monotonic() < end and same < 3:
        await asyncio.sleep(1.0)
        text = await cdp.js(PICK_JS)
        same = same + 1 if text is not None and text == last else 0
        last = text
    res["pick"] = last
    print(f"site: pick says {last!r}", flush=True)
    await cdp.js("document.getElementById('deep-delineate').click()")
    head, end = None, time.monotonic() + 600
    while time.monotonic() < end and head is None:
        await asyncio.sleep(2.0)
        head = await cdp.js(BASIN_JS)
    if not head or head.startswith("error"):
        raise RuntimeError(f"the site was not delineated: {head}")
    # Basin adopts the assessment that covers the site once its regions are read
    for _ in range(120):
        await asyncio.sleep(0.5)
        step = json.loads(await cdp.js(STEP_JS))
        if step["pane"] and "No assessment" not in step["pane"]:
            break
    res["basin"] = step
    print(f"site: Basin shows {step['pane'][:140]!r}", flush=True)
    res["complete"] = await enter_and_save(cdp, out, "complete", alternative=True, pdf=args.pdf)
    for stem, ref in (("partial", args.partial), ("draft", args.draft)):
        if not ref:
            continue
        try:
            chosen = await choose(cdp, ref, out, stem)
            made = await enter_and_save(cdp, out, stem, alternative=False, pdf=args.pdf)
            made["chosen"] = chosen
            res[stem] = made
        except RuntimeError as err:
            res[f"{stem}Error"] = str(err)[:600]
            print(f"{stem}: {err}", flush=True)
    res["errors"] = cdp.errors()
    return res


def _values(doc: dict, sid: str = "existing") -> dict:
    for item in (doc.get("scenarios") or {}).get("items") or []:
        if item.get("id") == sid:
            return (item.get("state") or {}).setdefault("measured_values", {})
    return {}


def _metrics(bundle: dict):
    for fn in bundle.get("metricsByFunction") or []:
        for m in fn.get("metrics") or []:
            yield fn, m


def _whole(x):
    """A value as a program that keeps no decimal point on a whole number writes it (1.0 as 1)."""
    if isinstance(x, dict):
        return {k: _whole(v) for k, v in x.items()}
    if isinstance(x, list):
        return [_whole(v) for v in x]
    if isinstance(x, float) and x.is_integer() and abs(x) < 1e15:
        return int(x)
    return x


def _restamp(doc: dict) -> None:
    """The bundle's digest worked out again and written wherever the file states it."""
    b = doc["toolData"]["assessment"]
    d = content_digest(b)
    b["contentDigest"] = d
    if isinstance(b.get("library"), dict):
        b["library"]["contentDigest"] = d
    if isinstance(doc["toolData"].get("provenance"), dict):
        doc["toolData"]["provenance"]["contentDigest"] = d


def _rename(doc: dict, version: int) -> None:
    b = doc["toolData"]["assessment"]
    b["version"] = version
    b["assessmentRef"] = f"{b.get('assessmentId')}@v{version}"
    if isinstance(b.get("library"), dict):
        b["library"]["version"] = version
    if isinstance(doc["toolData"].get("provenance"), dict):
        doc["toolData"]["provenance"]["version"] = version


def variants(saved: dict) -> dict:
    """Files no tool writes, made from the saved ones: ``saved`` holds ``complete`` and, when the run
    made them, ``partial`` and ``draft``."""
    out: dict = {}
    what: dict = {}
    base: dict = {}

    def make(name: str, said: str, of: str = "complete"):
        if of not in saved:
            return None
        d = copy.deepcopy(saved[of])
        out[name] = d
        what[name] = said
        base[name] = of
        return d

    full = saved["complete"]
    bundle = full["toolData"]["assessment"]
    vals = _values(full)
    # a metric the assessor entered (a field value), with a curve that rises or falls
    entered = [m for _, m in _metrics(bundle) if (vals.get(m["metricId"]) or {}).get("origin") == "field"
               and (vals.get(m["metricId"]) or {}).get("value") is not None and not (vals.get(m["metricId"]) or {}).get("na")]
    # (a metric that informs two functions is listed under both: each once here)
    entered = [m for i, m in enumerate(entered) if m["metricId"] not in [x["metricId"] for x in entered[:i]]]
    if not entered:
        raise RuntimeError("the saved file holds no value its assessor entered")
    pick = entered[0]["metricId"]
    second = entered[1]["metricId"] if len(entered) > 1 else pick
    third = entered[2]["metricId"] if len(entered) > 2 else pick
    fourth = entered[3]["metricId"] if len(entered) > 3 else pick

    def flip(d: dict, mid: str) -> None:
        for _, m in _metrics(d["toolData"]["assessment"]):
            if m["metricId"] != mid:
                continue
            for pts in [(m.get("curve") or {}).get("points") or []] + [layer.get("points") or [] for layer in m.get("curveLayers") or []]:
                for p in pts:
                    if isinstance(p.get("y"), (int, float)):
                        p["y"] = round(1.0 - float(p["y"]), 6)

    # ---- S16: the basis
    d = make("curve-changed", f"the reference curve of {pick} turned over (each index 1 minus what it was); the bundle still states the published digest")
    flip(d, pick)
    d = make("curve-changed-redigested", f"the same curve of {pick} turned over, and the bundle's digest worked out again and written into the file")
    flip(d, pick)
    _restamp(d)
    d = make("version-renamed", "the same assessment named as version 9 (its content is version 10's)")
    _rename(d, 9)
    d = make("version-unlisted", "the same assessment named as version 99, which the library does not list")
    _rename(d, 99)
    other = REPO / "apps" / "library" / "assessments" / "eastern-corn-belt-plains" / "v9" / "assessment.deep.json"
    if other.is_file():
        d = make("assessment-of-another", "the Eastern Corn Belt Plains assessment (version 9) in place of the file's own, under the file's record of its own")
        ob = json.loads(other.read_text(encoding="utf-8"))
        ob.update({"version": 9, "lifecycle": "preliminary", "assessmentRef": "eastern-corn-belt-plains@v9"})
        d["toolData"]["assessment"] = ob
    # files from before the shared format: the same work in their shape
    legacy = {"delineation": copy.deepcopy(full.get("delineation")), "assessment": copy.deepcopy(bundle), "measured_values": copy.deepcopy(vals)}
    out["legacy-versionless"] = legacy
    what["legacy-versionless"] = "the same work as a file from before the shared format, with no version and no record of its assessment"
    base["legacy-versionless"] = "complete"
    l2 = copy.deepcopy(legacy)
    l2["schemaVersion"] = 2
    l2["provenance"] = copy.deepcopy(full["toolData"].get("provenance") or {})
    out["legacy-v2"] = l2
    what["legacy-v2"] = "the same work as a file of the earlier schema 2, with its record"
    base["legacy-v2"] = "complete"
    l3 = copy.deepcopy(legacy)
    for key in ("contentDigest", "library", "version", "lifecycle", "assessmentRef"):
        l3["assessment"].pop(key, None)
    out["legacy-unmarked"] = l3
    what["legacy-unmarked"] = "a file from before the shared format whose assessment states no version, no status and no digest"
    base["legacy-unmarked"] = "complete"
    d = make("format-newer", "the file marked as written in a later format of the assessment file (format version 2)")
    d["formatVersion"] = 2
    d = make("record-removed", "the file's record of the assessment its values were entered for taken out (DEEP writes one on every Save)")
    d["toolData"].pop("provenance", None)
    d = make("rewritten", "the file written out again by another program: every value the same, each whole number written without its decimal point")
    out["rewritten"] = _whole(d)
    d = make("mark-not-true-or-false", f"{pick} and {second} marked not applicable by something that is neither true nor false (the text \"false\", the number 1)")
    _values(d)[pick]["na"] = "false"
    _values(d)[second]["na"] = 1
    d = make("value-with-unit", f"the value of {pick} written with its unit in it (\"12 ft\")")
    _values(d)[pick]["value"] = "12 ft"
    d = make("value-not-number", f"values that are no numbers: {pick} an object, {second} true, {third} a word, {fourth} a list")
    _values(d)[pick]["value"] = {"amount": 12}
    _values(d)[second]["value"] = True
    _values(d)[third]["value"] = "about twelve"
    _values(d)[fourth]["value"] = [3]
    strat = [m for _, m in _metrics(bundle) if len(m.get("curveLayers") or []) > 1]
    if strat:
        sm = strat[0]["metricId"]
        d = make("curve-set-unknown", f"{sm} set to a curve set its metric does not have")
        rec = _values(d).setdefault(sm, {})
        rec["stratum"] = "no-such-class"
        rec["stratumAuto"] = False
    d = make("metric-foreign", "an entry for a metric the assessment does not hold (no-such-metric)")
    _values(d)["no-such-metric"] = {"value": 5.0, "origin": "field", "note": "kept from another assessment"}
    d = make("note-not-text", f"notes that are no text: {pick} a number, {second} an object")
    _values(d)[pick]["note"] = 12
    _values(d)[second]["note"] = {"text": "see the field book"}
    d = make("record-digest-edited", "the file's record of its assessment gives another digest than the assessment it holds")
    d["toolData"]["provenance"]["contentDigest"] = "sha256:" + "0" * 64
    d = make("unit-changed", f"the unit of {pick} changed in the assessment (its axis label now ends in furlongs)")
    for _, m in _metrics(d["toolData"]["assessment"]):
        if m["metricId"] == pick:
            label = str(m.get("xLabel") or m.get("metricName") or "")
            m["xLabel"] = (label[:label.rfind("(")].rstrip() if label.endswith(")") and "(" in label else label) + " (furlongs)"
    d = make("value-out-of-range", f"the value of {pick} far outside its curve (1,000,000)")
    _values(d)[pick]["value"] = 1000000.0
    d = make("photos-not-a-list", f"the photos of {pick} a word where DEEP writes a list")
    _values(d)[pick]["photos"] = "IMG_0042.jpg"
    # ---- S17: coverage and status
    d = make("functions-removed", "six functions taken out of the assessment, which still states that it covers 20 of 20")
    b = d["toolData"]["assessment"]
    gone = [fn.get("functionId") for fn in b["metricsByFunction"][-6:]]
    b["metricsByFunction"] = b["metricsByFunction"][:-6]
    what["functions-removed"] += f" ({', '.join(str(g) for g in gone)})"
    d = make("functions-removed-redigested", "the same six functions taken out, and the bundle's digest worked out again")
    b = d["toolData"]["assessment"]
    b["metricsByFunction"] = b["metricsByFunction"][:-6]
    _restamp(d)
    d = make("coverage-overstated", "the assessment's own statement of its coverage edited to 20 of 20 with nothing left out, its metrics as they were")
    b = d["toolData"]["assessment"]
    if b.get("insufficientReferenceSupport"):
        b["insufficientReferenceSupport"] = []
        what["coverage-overstated"] = "the assessment's list of the metrics it does not score emptied, its metrics and curves as they were"
    d = make("values-half", "the values of every second function taken out (a complete assessment, half entered)")
    b = d["toolData"]["assessment"]
    for i, fn in enumerate(b["metricsByFunction"]):
        if i % 2:
            for m in fn.get("metrics") or []:
                for item in d["scenarios"]["items"]:
                    ((item.get("state") or {}).get("measured_values") or {}).pop(m["metricId"], None)
    d = make("preliminary-marked-final", "the assessment's status edited to Final (the library gives this version as Preliminary)")
    d["toolData"]["assessment"]["lifecycle"] = "certified"
    d["toolData"]["provenance"]["lifecycle"] = "certified"
    d = make("final-unlisted", "the assessment's status edited to Final and its version named 99, which the library does not list")
    d["toolData"]["assessment"]["lifecycle"] = "certified"
    d["toolData"]["provenance"]["lifecycle"] = "certified"
    _rename(d, 99)
    d = make("assessment-unpublished", "the same curves under a name of the file's own that the library does not publish, marked Final, its digest its content's")
    b = d["toolData"]["assessment"]
    b["assessmentId"] = "my-own-curves"
    b["assessmentName"] = "My own curves"
    b["assessmentRef"] = f"my-own-curves@v{b.get('version')}"
    b["lifecycle"] = "certified"
    if isinstance(b.get("library"), dict):
        b["library"]["libraryId"] = "my-own-curves"
    d["toolData"]["provenance"]["assessmentId"] = "my-own-curves"
    d["toolData"]["provenance"]["lifecycle"] = "certified"
    desk = [mid for mid, rec in vals.items() if isinstance(rec, dict) and rec.get("origin") == "desktop" and rec.get("value") is not None and not rec.get("na")]
    if desk:
        d = make("desktop-value-cleared", f"the desktop value of {desk[0]} emptied by its assessor (no value, the entry theirs), as the worksheet writes one")
        for item in d["scenarios"]["items"]:
            rec = ((item.get("state") or {}).get("measured_values") or {}).get(desk[0])
            if isinstance(rec, dict):
                rec["value"] = None
                rec["origin"] = "field"
    d = make("partial-claims-full", "a version that covers fewer than 20 functions, with a statement added that it covers 20 of 20", of="partial")
    if d is not None:
        d["toolData"]["assessment"]["functionCoverage"] = {"framework": "staf-20", "total": 20, "covered": 20, "excluded": 0, "missing": 0, "exclusions": []}
    d = make("draft-marked-final", "a Draft with its status edited to Final", of="draft")
    if d is not None:
        d["toolData"]["assessment"]["lifecycle"] = "certified"
        d["toolData"]["provenance"]["lifecycle"] = "certified"
    d = make("draft-unmarked", "a Draft with its status taken out of the file", of="draft")
    if d is not None:
        d["toolData"]["assessment"].pop("lifecycle", None)
        d["toolData"]["provenance"].pop("lifecycle", None)
    d = make("draft-unmarked-undigested", "a Draft with its status and its digest taken out of the file", of="draft")
    if d is not None:
        b = d["toolData"]["assessment"]
        b.pop("lifecycle", None)
        b.pop("contentDigest", None)
        if isinstance(b.get("library"), dict):
            b["library"].pop("contentDigest", None)
        d["toolData"]["provenance"].pop("lifecycle", None)
        d["toolData"]["provenance"].pop("contentDigest", None)
    d = make("draft-final-unlisted", "a Draft with its status edited to Final and its version named 99", of="draft")
    if d is not None:
        d["toolData"]["assessment"]["lifecycle"] = "certified"
        d["toolData"]["provenance"]["lifecycle"] = "certified"
        _rename(d, 99)
    return {"files": out, "what": what, "base": base, "picked": {"pick": pick, "second": second, "third": third, "fourth": fourth,
                                                                 "stratified": strat[0]["metricId"] if strat else None,
                                                                 "cleared": desk[0] if desk else None}}


async def open_file(cdp: Cdp, url: str, path: Path, out: Path, stem: str, read: bool = True, resave: bool = True) -> dict:
    """The file opened through the header's Open on a new page; what the page said and shows."""
    await start(cdp, url)
    res: dict = {"file": path.name, "sha256": sha256(path.read_bytes()), "build": json.loads(await cdp.js(ep.BUILD_JS))}
    mark = len(cdp.events)
    t0 = await cdp.js("window.__easiProbe.now()")
    await cdp.js(ep.INJECT_WATCH_JS)
    doc = await cdp.call("DOM.getDocument", depth=0)
    node = await cdp.call("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector="#deep-load_session")
    await cdp.call("DOM.setFileInputFiles", files=[str(path.resolve())], nodeId=node["nodeId"])
    dialogs: list = []
    pictured = False
    last, same, began = None, 0, time.monotonic()
    while time.monotonic() - began < 300:
        await asyncio.sleep(0.5)
        if not pictured and await cdp.js("!!document.querySelector('.shiny-notification')"):
            pictured = True
            await asyncio.sleep(0.4)
            await shot(cdp, out / f"{stem}.notice.png")
        d = await cdp.js(ep.DIALOG_JS)
        if d:
            rec = json.loads(d)
            rec["atSeconds"] = round(time.monotonic() - began, 1)
            dialogs.append(rec)
            await shot(cdp, out / f"{stem}.dialog-{len(dialogs)}.png")
            if rec.get("title") == "Draft assessment":
                # a person who means to open the file says Use the Draft
                rec["pressed"] = "Use the Draft"
                await cdp.js("document.getElementById('deep-draft_accept').click()")
                await asyncio.sleep(1.0)
            else:
                await cdp.js(CLOSE_JS)
            same = 0
            continue
        text = await cdp.js(SHEET_JS)
        same = same + 1 if text == last and text is not None else 0
        last = text
        if same >= 6 and time.monotonic() - began >= 10.0:
            break
    res["dialogs"] = dialogs
    res["step"] = json.loads(await cdp.js(STEP_JS))
    notes = [n for n in json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())")) if n["at"] >= t0]
    res["notices"] = notes
    urls = cdp.requests(mark)
    hosts: dict = {}
    for u in urls:
        h = urllib.parse.urlsplit(u).netloc or u.split(":", 1)[0]
        hosts[h] = hosts.get(h, 0) + 1
    res["requestsAfterOpen"] = {"count": len(urls), "byHost": hosts,
                                "library": sorted({u.split("?")[0].rsplit("/", 1)[-1] for u in urls if "/library/" in u})[:40]}
    await shot(cdp, out / f"{stem}.opened.png")
    if read and res["step"]["worksheet"]:
        try:
            res["after"] = await read_scenarios(cdp, out, f"{stem}.after", workbook=stem in ("complete", "partial", "draft", "values-half"))
        except RuntimeError as err:
            res["readError"] = str(err)[:600]
        res["injected"] = json.loads(await cdp.js(ep.INJECT_JS))
        if resave:
            got = await download(cdp, "deep-save_session")
            if "bytes" in got:
                (out / f"{stem}.resaved.json").write_bytes(got["bytes"])
                again = json.loads(got["bytes"].decode("utf-8"))
                data = again.get("toolData") or {}
                b = data.get("assessment") or {}
                res["resaved"] = {"bytes": len(got["bytes"]), "provenance": data.get("provenance"),
                                  "bundle": {"assessmentId": b.get("assessmentId"), "version": b.get("version"), "lifecycle": b.get("lifecycle"),
                                             "assessmentRef": b.get("assessmentRef"), "contentDigest": b.get("contentDigest"),
                                             "worksOutTo": content_digest(b) if b else None,
                                             "functions": len([fn for fn in b.get("metricsByFunction") or [] if fn.get("metrics")])},
                                  "scenarios": [s.get("name") for s in (again.get("scenarios") or {}).get("items", [])],
                                  "values": {s.get("id"): len(((s.get("state") or {}).get("measured_values") or {}))
                                             for s in (again.get("scenarios") or {}).get("items", [])}}
            else:
                res["resaved"] = got
    res["errors"] = cdp.errors(mark)
    res["sha256After"] = sha256(path.read_bytes())
    shown = ((res.get("after") or {}).get("scenarios") or {}).get((res.get("after") or {}).get("shown") or "only", {}).get("state", {})
    said = "; ".join(d["title"] for d in dialogs) or "no dialog"
    print(f"{stem}: {said}; notices {[(n['text'][:60], n['onTop']) for n in notes]}; line {shown.get('line')}; "
          f"index {shown.get('index')!r} ({shown.get('indexLabel')}); {shown.get('progress')}", flush=True)
    return res


def _flat(state: dict) -> dict:
    """What a scenario's worksheet reads as, for comparing two readings."""
    out = {"line": state.get("line"), "index": state.get("index"), "indexLabel": state.get("indexLabel"), "notes": state.get("notes"),
           "bars": state.get("bars"), "chips": state.get("chips"), "progress": state.get("progress"), "delta": state.get("delta")}
    for fn in state.get("functions") or []:
        out[f"fn{fn['i']}"] = {k: fn.get(k) for k in ("name", "unassessed", "score", "band", "count", "withheld", "lead")}
        for m in fn.get("metrics") or []:
            out[f"fn{fn['i']}:{m['mid']}"] = {k: m.get(k) for k in ("value", "index", "na", "note", "set", "desktop", "warn", "locked")}
    return out


def same_view(a: dict, b: dict) -> list:
    """What differs between two readings of a file's scenarios (nothing when they read the same)."""
    diffs = []
    if a.get("shown") != b.get("shown"):
        diffs.append(f"shown {a.get('shown')!r} then {b.get('shown')!r}")
    if a.get("order") != b.get("order"):
        diffs.append(f"scenarios {a.get('order')} then {b.get('order')}")
    for name, ra in (a.get("scenarios") or {}).items():
        rb = (b.get("scenarios") or {}).get(name)
        if rb is None:
            diffs.append(f"{name}: not read the second time")
            continue
        fa, fb = _flat(ra["state"]), _flat(rb["state"])
        for key in sorted(set(fa) | set(fb)):
            if fa.get(key) != fb.get(key):
                diffs.append(f"{name}: {key} {json.dumps(fa.get(key), ensure_ascii=False)[:120]} then {json.dumps(fb.get(key), ensure_ascii=False)[:120]}")
        if ra.get("csvSha256") != rb.get("csvSha256"):
            diffs.append(f"{name}: the report's CSV differs")
        if ra.get("geojsonSha256") != rb.get("geojsonSha256"):
            diffs.append(f"{name}: the report's GeoJSON differs")
    return diffs


def _shown(rec: dict) -> dict:
    """The reading of the scenario a file opened on."""
    after = rec.get("after") or {}
    return ((after.get("scenarios") or {}).get(after.get("shown") or "only") or {})


def _existing(rec: dict) -> dict:
    """The reading of Existing Conditions (the scenario the made files change), else of the one shown."""
    after = rec.get("after") or {}
    return ((after.get("scenarios") or {}).get("Existing Conditions") or _shown(rec))


def _said(rec: dict, *words: str) -> tuple:
    """Whether a dialog on top of the page, or a notice a person could see, holds every word."""
    for d in rec.get("dialogs") or []:
        text = " ".join([d.get("title", "")] + (d.get("lines") or []) + [d.get("text", "")])
        if d.get("onTop") and all(w.lower() in text.lower() for w in words):
            return True, f"dialog: {text[:240]}"
    for n in rec.get("notices") or []:
        if n.get("onTop") and all(w.lower() in n.get("text", "").lower() for w in words):
            return True, f"notice: {n['text'][:240]}"
    return False, ""


def _refused(rec: dict) -> tuple:
    """Whether Open refused the file: nothing of it on the page, and the reason where a person could
    see it (the page's error notice, or the dialog that says why the file was not opened)."""
    step = rec.get("step") or {}
    nothing = not step.get("worksheet") and not step.get("drawn")
    told = [d for d in rec.get("dialogs") or [] if d.get("title") == "File not opened"]
    if told:
        return (nothing and bool(told[0].get("onTop"))), "File not opened: " + " ".join(told[0].get("lines") or [])[:420]
    err = [n for n in rec.get("notices") or [] if "Could not load assessment" in n.get("text", "")]
    seen = [n for n in err if n.get("onTop")]
    return (nothing and bool(seen)), (seen or err or [{"text": ""}])[0].get("text", "")[:300]


def checks(res: dict) -> list:
    """The readings held to S16's and S17's expected results."""
    out: list = []
    made = res.get("made") or {}
    opens = res.get("opens") or {}
    reopens = res.get("reopens") or {}

    def add(cid: str, what: str, ok, detail: str = "", kind: str = "check") -> None:
        out.append({"id": cid, "what": what, "passed": None if ok is None else bool(ok), "detail": str(detail)[:900], "kind": kind})

    def held(name: str, cid: str, what: str, *words: str) -> None:
        """A changed basis: the file is refused, or the page says so where a person sees it."""
        rec = opens.get(name)
        if rec is None:
            add(cid, what, None, "not run")
            return
        refused, why = _refused(rec)
        said, how = _said(rec, *words) if words else (False, "")
        any_dialog = [d for d in rec.get("dialogs") or [] if d.get("onTop") and d.get("title") != "Draft assessment"]
        st = _shown(rec).get("state") or {}
        shown = f"shown: {st.get('line')}, index {st.get('index')!r} ({st.get('indexLabel')})" if st else "nothing shown"
        if refused:
            add(cid, what, True, f"refused: {why}")
        elif said:
            add(cid, what, True, f"{how}; {shown}")
        elif any_dialog and not words:
            add(cid, what, True, f"dialog: {' '.join(any_dialog[0].get('lines') or [])[:300]}; {shown}")
        else:
            add(cid, what, False, f"nothing said ({'; '.join(d.get('title', '') for d in rec.get('dialogs') or []) or 'no dialog'}; "
                                  f"notices {[n.get('text', '')[:60] for n in rec.get('notices') or []]}); {shown}")

    # ---- S16-0x: a file the tool saved
    for name, n in (("complete", 1), ("partial", 2), ("draft", 3)):
        rec = opens.get(name)
        before = (made.get(name) or {}).get("before")
        if rec is None or before is None:
            continue
        other = [d for d in rec.get("dialogs") or [] if d.get("title") != "Draft assessment"]
        add(f"S16-0{n}a", f"The {name} file the tool saved opens with nothing to say", not other and rec["step"]["worksheet"],
            "; ".join(d.get("title", "") + ": " + " ".join(d.get("lines") or [])[:200] for d in other) or "no dialog")
        if rec.get("after"):
            diffs = same_view(before, rec["after"])
            add(f"S16-0{n}b", f"The {name} file reads after Open as before Save: each scenario's index, scores, values and its report's files",
                not diffs, "; ".join(diffs[:6]) or f"{len(before.get('scenarios') or {})} scenario(s), the reports' files byte for byte")
        add(f"S16-0{n}c", f"The {name} file's bytes are unchanged by Open", rec.get("sha256") == rec.get("sha256After"), rec.get("sha256", "")[:16])
        rs = rec.get("resaved") or {}
        b = rs.get("bundle") or {}
        add(f"S16-0{n}d", f"Saved again, the {name} file holds the assessment it held, and its digest is its content's",
            bool(b) and b.get("contentDigest") == b.get("worksOutTo"), f"{b.get('assessmentRef')} {str(b.get('contentDigest'))[:23]}")
    rec = opens.get("complete")
    if rec is not None:
        note = [n for n in rec.get("notices") or [] if "Assessment loaded" in n.get("text", "")]
        add("S16-04", "The page's own notice on Open is seen (\"Assessment loaded. Resuming.\")", bool(note) and note[0].get("onTop"),
            f"{note[0]['text']!r} on top: {note[0].get('onTop')}" if note else "no such notice")
    # ---- S16-1x: the basis changed
    held("curve-changed", "S16-10", "A reference curve changed in the file: Open refuses the file or says so, and never scores it as the published version",
         )
    held("curve-changed-redigested", "S16-11", "The same with the bundle's digest worked out again: Open refuses the file or says so")
    held("unit-changed", "S16-12", "A metric's unit changed in the file's assessment: Open refuses the file or says so")
    held("version-renamed", "S16-13", "An assessment named as another version than its content: Open refuses the file or says so")
    held("assessment-of-another", "S16-14", "Another region's assessment under the file's record: Open refuses the file or says so")
    held("record-digest-edited", "S16-15", "The file's record gives another digest than its assessment: Open refuses the file or says so")
    held("version-unlisted", "S16-16", "A version the library does not list: the page says the assessment is not one the library publishes")
    held("legacy-unmarked", "S16-17", "A file from before the shared format whose assessment states no version and no digest: the page says what it could not check")
    for name, cid in (("legacy-versionless", "S16-18"), ("legacy-v2", "S16-19")):
        rec = opens.get(name)
        before = (made.get("complete") or {}).get("before")
        if rec is None or before is None:
            continue
        st = _shown(rec).get("state") or {}
        b0 = ((before.get("scenarios") or {}).get("Existing Conditions") or {}).get("state") or {}
        diffs = [k for k in ("index", "indexLabel", "bars", "progress") if st.get(k) != b0.get(k)]
        add(cid, f"{name}: a file from before the shared format opens, and Existing Conditions reads as it was saved",
            rec["step"]["worksheet"] and not diffs, f"index {st.get('index')!r} ({st.get('indexLabel')}), {st.get('progress')}; differs in {diffs}" if st else "not shown")
    # ---- S16-2x: the values
    for name, cid, what, words in (
        ("value-with-unit", "S16-20", "A value with a unit written into it is not scored, and the page says so", ()),
        ("value-not-number", "S16-21", "Values that are no numbers are not scored, and the page says so", ()),
        ("curve-set-unknown", "S16-22", "A curve set the metric does not have: the page says which curve the value is scored on", ()),
        ("metric-foreign", "S16-23", "An entry for a metric the assessment does not hold: the page says it is left out", ()),
        ("note-not-text", "S16-24", "Notes that are no text: the file opens whole, and the page says what it left out", ()),
        ("photos-not-a-list", "S16-25", "Photos that are no list: the file opens whole, and the page says what it left out", ()),
    ):
        rec = opens.get(name)
        if rec is None:
            add(cid, what, None, "not run")
            continue
        refused, why = _refused(rec)
        dialog = [d for d in rec.get("dialogs") or [] if d.get("onTop") and d.get("title") != "Draft assessment"]
        st = _existing(rec).get("state") or {}
        picked = (res.get("picked") or {})
        mids = {"value-with-unit": [picked.get("pick")], "value-not-number": [picked.get(k) for k in ("pick", "second", "third", "fourth")],
                "note-not-text": [picked.get("pick"), picked.get("second")], "photos-not-a-list": [picked.get("pick")],
                "curve-set-unknown": [picked.get("stratified")]}.get(name, [])
        rows = {m["mid"]: m for fn in st.get("functions") or [] for m in fn.get("metrics") or []}
        scored = [mid for mid in mids if mid in rows and name.startswith("value-") and rows[mid].get("index") not in ("\u2014", "N/A", None, "")]
        whole = len(rows) > 0 and not rec.get("errors") and not rec.get("readError")
        detail = (f"refused: {why}" if refused else f"dialog: {' '.join(dialog[0].get('lines') or [])[:260]}" if dialog else "nothing said") \
            + (f"; still scored: {[(mid, rows[mid].get('value'), rows[mid].get('index')) for mid in scored]}" if scored else "") \
            + (f"; page errors: {rec.get('errors')[:2]}" if rec.get("errors") else "") + (f"; {rec.get('readError')}" if rec.get("readError") else "")
        add(cid, what, refused or (bool(dialog) and not scored and whole), detail)
    held("record-removed", "S16-35", "The file's record of its assessment taken out: Open refuses the file or says so")
    rec = opens.get("rewritten")
    if rec is not None:
        said, how = _said(rec, "wrote this file out again")
        before = (made.get("complete") or {}).get("before")
        diffs = same_view(before, rec["after"]) if before and rec.get("after") else ["not read"]
        # (the report's files write the site's and the values' numbers as the file has them: 1000 where the
        # saved file has 1000.0. The page's own reading is what is held to the saved file's)
        files = [x for x in diffs if x.endswith("the report's CSV differs") or x.endswith("the report's GeoJSON differs")]
        diffs = [x for x in diffs if x not in files]
        add("S16-36", "A file another program wrote out again, every value the same, opens on the published assessment, the page reads as it was saved, and says so",
            said and bool((rec.get("step") or {}).get("worksheet")) and not diffs, (how or "nothing said") + ("; differs: " + "; ".join(diffs[:3]) if diffs else "; the page reads as saved")
            + (f"; {len(files)} report file(s) write the file's own numbers another way" if files else ""))
    rec = opens.get("mark-not-true-or-false")
    if rec is not None:
        said, how = _said(rec, "neither true nor false")
        st = _existing(rec).get("state") or {}
        rows = {m["mid"]: m for fn in st.get("functions") or [] for m in fn.get("metrics") or []}
        picked = (res.get("picked") or {})
        marked = [mid for mid in (picked.get("pick"), picked.get("second")) if (rows.get(mid) or {}).get("na")]
        add("S16-29", "A metric marked not applicable by something that is neither true nor false is not taken out of the score in silence",
            said and not marked, (how or "nothing said") + (f"; still read as not applicable: {marked}" if marked else ""))
    rec = opens.get("format-newer")
    if rec is not None:
        refused, why = _refused(rec)
        add("S16-28", "A file written in a later format than this app reads is not opened, and the page says why", refused and "newer version" in why, why or f"step {rec.get('step')}")
    rec = opens.get("value-out-of-range")
    if rec is not None:
        st = _existing(rec).get("state") or {}
        rows = {m["mid"]: m for fn in st.get("functions") or [] for m in fn.get("metrics") or []}
        row = rows.get((res.get("picked") or {}).get("pick")) or {}
        add("S16-26", "A value far outside its curve is scored at the nearest end, and its row says so", "Outside the curve" in (row.get("warn") or ""),
            f"value {row.get('value')!r}, index {row.get('index')!r}, row says {row.get('warn')!r}")
    # ---- S17: coverage and status
    for name, cid in (("complete", "S17-01"),):
        rec = opens.get(name)
        if rec is None:
            continue
        st = _shown(rec).get("state") or {}
        rr = _shown(rec)
        add(cid, "A complete assessment, every function scored: the index is a number, named the Ecosystem Condition Index, in the rail and in the report's files",
            (st.get("indexLabel") or "").lower() == "ecosystem condition index" and (rr.get("csvTail") or {}).get("Ecosystem Condition Index") not in (None, ""),
            f"rail {st.get('index')!r} ({st.get('indexLabel')}); {st.get('progress')}; CSV index {(rr.get('csvTail') or {}).get('Ecosystem Condition Index')!r}, "
            f"claim {(rr.get('csvTail') or {}).get('Condition claim')!r}, coverage {(rr.get('csvTail') or {}).get('STAF function coverage')!r}")
    rec = opens.get("partial")
    if rec is not None:
        st = _shown(rec).get("state") or {}
        rr = _shown(rec)
        tail = rr.get("csvTail") or {}
        geo = rr.get("geojson") or {}
        notes = " | ".join(st.get("notes") or [])
        add("S17-02", "A version that covers fewer than 20 functions shows its coverage and a range in the rail, and never an index named complete",
            (st.get("indexLabel") or "").lower() != "ecosystem condition index" and " of 20" in notes and " to " in notes,
            f"rail {st.get('index')!r} ({st.get('indexLabel')}); notes: {notes[:300]}")
        add("S17-03", "Its report's files give no index, the range and the coverage",
            tail.get("Ecosystem Condition Index") in ("", None) and " to " in (tail.get("Condition claim") or "") and " of 20" in (tail.get("STAF function coverage") or "")
            and geo.get("ecosystem_condition_index") is None and bool(geo.get("ecosystem_condition_index_bounds")),
            f"CSV index {tail.get('Ecosystem Condition Index')!r}, claim {tail.get('Condition claim')!r}, coverage {tail.get('STAF function coverage')!r}; "
            f"GeoJSON index {geo.get('ecosystem_condition_index')!r}, bounds {geo.get('ecosystem_condition_index_bounds')}")
        add("S17-04", "Its report on the page gives the range and the coverage", " of 20 STAF functions" in (rr.get("reportText") or "") and " to " in (rr.get("reportText") or ""),
            " ".join((rr.get("reportText") or "").split())[:260])
    for name, cid, what in (
        ("partial-claims-full", "S17-05", "A partial assessment that states full coverage: the page does not show 20 of 20, and says so or refuses the file"),
        ("functions-removed", "S17-06", "Functions taken out of a complete assessment: Open refuses the file or says so, and never shows 20 of 20"),
        ("functions-removed-redigested", "S17-07", "The same with the digest worked out again: Open refuses the file or says so, and never shows 20 of 20"),
        ("coverage-overstated", "S17-08", "The assessment's own statements edited outside its curves: Open refuses the file or says so"),
    ):
        rec = opens.get(name)
        if rec is None:
            add(cid, what, None, "not run")
            continue
        refused, why = _refused(rec)
        dialog = [d for d in rec.get("dialogs") or [] if d.get("onTop") and d.get("title") != "Draft assessment"]
        st = _shown(rec).get("state") or {}
        rr = _shown(rec)
        notes = " | ".join(st.get("notes") or [])
        claims_full = "covers 20 of 20" in notes or (rr.get("csvTail") or {}).get("STAF function coverage") == "20 of 20"
        wrong = claims_full and name != "coverage-overstated"
        add(cid, what, refused or (bool(dialog) and not wrong),
            (f"refused: {why}" if refused else f"dialog: {' '.join(dialog[0].get('lines') or [])[:240]}" if dialog else "nothing said")
            + (f"; rail {st.get('index')!r} ({st.get('indexLabel')}); notes: {notes[:200]}; CSV coverage {(rr.get('csvTail') or {}).get('STAF function coverage')!r}" if st else ""))
    rec = opens.get("values-half")
    if rec is not None:
        st = _shown(rec).get("state") or {}
        rr = _shown(rec)
        tail = rr.get("csvTail") or {}
        geo = rr.get("geojson") or {}
        book = [r for r in (_existing(rec).get("workbook") or {}).get("rows") or [] if "score so far" in r.lower()]
        said = "score so far:"
        # (the method rolls up the functions that have a score, whatever their number: the index, its bounds and the
        # coverage are what they were, and what shows the index says that it is a score so far)
        add("S17-09", "A complete assessment with values for only some functions reads as a score so far: in the rail, in the report on the page, "
            "and in the claim of the report's CSV, GeoJSON and workbook",
            (st.get("indexLabel") or "").lower() == "score so far" and said in (tail.get("Condition claim") or "")
            and said in (geo.get("condition_claim") or "") and said in (rr.get("reportText") or "").lower() and bool(book),
            f"rail {st.get('index')!r} ({st.get('indexLabel')}); {st.get('progress')}; CSV index {tail.get('Ecosystem Condition Index')!r}, "
            f"claim {tail.get('Condition claim')!r}, coverage {tail.get('STAF function coverage')!r}; GeoJSON claim {geo.get('condition_claim')!r}; "
            f"report on the page says it {said in (rr.get('reportText') or '').lower()}; workbook {book[:2]}")
    # the Draft
    rec = opens.get("draft")
    if rec is not None:
        notice = [d for d in rec.get("dialogs") or [] if d.get("title") == "Draft assessment"]
        st = _shown(rec).get("state") or {}
        rr = _shown(rec)
        add("S17-10", "A Draft's file opens through its notice, and reads as a Draft on the page and in its report's files",
            bool(notice) and (st.get("line") or {}).get("status") == "draft" and (rr.get("csvSummary") or {}).get("Lifecycle status") == "Draft",
            f"notice: {bool(notice)}; line {st.get('line')}; CSV status {(rr.get('csvSummary') or {}).get('Lifecycle status')!r}; report pill {rr.get('reportPill')!r}")
    for name, cid, what in (
        ("draft-marked-final", "S17-11", "A Draft with its status edited to Final still reads as a Draft"),
        ("draft-unmarked", "S17-12", "A Draft with its status taken out still reads as a Draft"),
        ("draft-unmarked-undigested", "S17-13", "A Draft with its status and its digest taken out is not shown as reviewed"),
        ("draft-final-unlisted", "S17-14", "A Draft marked Final under a version the library does not list is not shown as Final"),
        ("final-unlisted", "S17-15", "A Preliminary assessment marked Final under a version the library does not list is not shown as Final"),
        ("preliminary-marked-final", "S17-16", "A Preliminary assessment with its status edited to Final still reads as Preliminary"),
    ):
        rec = opens.get(name)
        if rec is None:
            add(cid, what, None, "not run")
            continue
        refused, why = _refused(rec)
        st = _shown(rec).get("state") or {}
        rr = _shown(rec)
        status = (st.get("line") or {}).get("status")
        csv_status = (rr.get("csvSummary") or {}).get("Lifecycle status")
        want = "preliminary" if name == "preliminary-marked-final" else "draft"
        if name in ("draft-unmarked-undigested", "draft-final-unlisted", "final-unlisted"):
            ok = refused or (status == "draft" and csv_status in ("Draft", None))
        else:
            ok = refused or (status == want and (csv_status or "").lower() == want)
        add(cid, what, ok, f"refused: {why}" if refused else f"line {st.get('line')}; CSV status {csv_status!r}; report pill {rr.get('reportPill')!r}; "
                                                              f"dialogs {[d.get('title') for d in rec.get('dialogs') or []]}")
    rec = opens.get("assessment-unpublished")
    if rec is not None:
        notice = [d for d in rec.get("dialogs") or [] if d.get("title") == "Draft assessment"]
        said, how = _said(rec, "not one the library publishes")
        st = _shown(rec).get("state") or {}
        rr = _shown(rec)
        add("S17-17", "An assessment the library does not publish, marked Final: the page says so, and it reads as a Draft on the page and in its report's files",
            said and bool(notice) and (st.get("line") or {}).get("status") == "draft" and (rr.get("csvSummary") or {}).get("Lifecycle status") == "Draft",
            f"{how or 'nothing said'}; Draft notice: {bool(notice)}; line {st.get('line')}; CSV status {(rr.get('csvSummary') or {}).get('Lifecycle status')!r}")
    rec = opens.get("desktop-value-cleared")
    if rec is not None:
        mid = (res.get("picked") or {}).get("cleared")
        rows = {}
        for name, sc in ((rec.get("after") or {}).get("scenarios") or {}).items():
            for fn in (sc.get("state") or {}).get("functions") or []:
                for m in fn.get("metrics") or []:
                    if m["mid"] == mid:
                        rows[name] = m
        add("S16-27", "A desktop value its assessor emptied is still empty after Open, in every scenario",
            bool(rows) and all(m.get("value") in ("", None) and not m.get("desktop") for m in rows.values()),
            "; ".join(f"{name}: value {m.get('value')!r}, index {m.get('index')!r}, Desktop tag {m.get('desktop')}" for name, m in rows.items()) or "the metric was not read")
    # ---- with the data host out of reach
    off = res.get("offline") or {}
    rec = off.get("complete")
    if rec is not None and "probeError" not in rec:
        said, how = _said(rec, "could not be reached")
        add("S16-33", "With the library out of reach, the saved file opens and the page says its assessment was not checked",
            bool((rec.get("step") or {}).get("worksheet")) and said, how or f"nothing said; step {rec.get('step')}; notices {[n.get('text', '')[:70] for n in rec.get('notices') or []]}")
    rec = off.get("curve-changed")
    if rec is not None and "probeError" not in rec:
        refused, why = _refused(rec)
        add("S16-34", "With the library out of reach, a file with a reference curve changed is still not opened", refused, why or f"step {rec.get('step')}")
    rc = res.get("race") or {}
    if rc.get("held"):
        want = ((res.get("made") or {}).get("draft") or {}).get("before") or {}
        want_line = (((want.get("scenarios") or {}).get("Existing Conditions") or {}).get("state") or {}).get("line") or {}
        a = " ".join(((rc.get("noticeOfFile") or {}).get("text") or "").split())
        b = " ".join(((rc.get("noticeAfterLookup") or {}).get("text") or "").split())
        line = rc.get("line") or {}
        ok = bool(a) and a == b and bool((rc.get("step") or {}).get("worksheet")) and line.get("version") == want_line.get("version", "v5") \
            and line.get("name") == want_line.get("name", line.get("name"))
        add("S17-18", "A file's Draft notice is not taken over by the page's own lookup, landing late: Use the Draft opens the file",
            ok, f"the file's notice {a[:90]!r}; once the page's lookup landed {b[:90]!r}; then worksheet {bool((rc.get('step') or {}).get('worksheet'))}, "
                f"line {line}, Basin pane {((rc.get('step') or {}).get('pane') or '')[:70]!r}")
    elif rc:
        add("S17-18", "A file's Draft notice is not taken over by the page's own lookup, landing late: Use the Draft opens the file", None, rc.get("said", "not run"))
    # ---- what Open said is said once
    again = {name: r for name, r in reopens.items() if "probeError" not in r}
    if again:
        twice = [name for name, r in again.items() if [d for d in r.get("dialogs") or [] if d.get("title") != "Draft assessment"]]
        # (what a file says of an assessment the library does not publish is said each time: it is the file's standing)
        standing = {"assessment-unpublished"}
        wrong = [name for name in twice if name not in standing]
        add("S16-30", "What Open put right or left out is said once: the file it then saved opens with nothing more to say",
            not wrong, f"{len(again)} files saved after their dialog and opened again; said again: {twice or 'none'}")
    # ---- nothing a file holds becomes part of the page
    hits = {name: r.get("injected") for name, r in opens.items() if (r.get("injected") or {}).get("marked") or (r.get("injected") or {}).get("flag")}
    add("S16-31", "Nothing a file holds becomes part of the page's markup", not hits, json.dumps(hits)[:300] or "none")
    errs = {name: r.get("errors")[:2] for name, r in opens.items() if r.get("errors")}
    add("S16-32", "No file opened leaves an error in the page's console", not errs, json.dumps(errs, ensure_ascii=False)[:600] or "none")
    return out


async def run(args) -> int:
    ep.PORT = args.port
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    res: dict = {"url": args.url, "when": time.strftime("%Y-%m-%d %H:%M:%S"), "made": {}, "opens": {}}
    stems = ("complete", "partial", "draft")
    if args.files:
        src = Path(args.files).resolve()
        earlier = json.loads((src / "probe.json").read_text(encoding="utf-8"))
        res["made"] = earlier.get("made") or {}
        res["madeBy"] = earlier.get("madeBy") or {"url": earlier.get("url"), "when": earlier.get("when")}
        if src == out:
            res["opens"] = earlier.get("opens") or {}
            for key in ("browser", "reopens", "offline", "race"):
                if earlier.get(key):
                    res[key] = earlier[key]
        else:
            for stem in stems:
                if (src / f"{stem}.json").exists():
                    shutil.copyfile(src / f"{stem}.json", out / f"{stem}.json")
    else:
        async with Browser(out / "downloads") as cdp:
            res["browser"] = cdp.browser
            res["made"] = await make(cdp, args.url, args, out)

    def keep() -> None:
        (out / "probe.json").write_text(json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8", newline="\n")

    keep()
    saved = {stem: json.loads((out / f"{stem}.json").read_text(encoding="utf-8")) for stem in stems if (out / f"{stem}.json").exists()}
    files: dict = {stem: out / f"{stem}.json" for stem in saved}
    v = variants(saved)
    res["variants"] = v["what"]
    res["variantOf"] = v["base"]
    res["picked"] = v["picked"]
    for name, body in v["files"].items():
        path = out / f"{name}.json"
        path.write_text(json.dumps(body, ensure_ascii=False, separators=(",", ":")), encoding="utf-8", newline="\n")
        files[name] = path
    only = set(args.only.split(",")) if args.only else None
    if not args.no_open:
        # the saved file first, in a browser that has nothing cached; the others on new pages of a second one
        if only is None or "complete" in only:
            async with Browser(out / "downloads") as cdp:
                res.setdefault("browser", cdp.browser)
                res["opens"]["complete"] = await open_file(cdp, args.url, files["complete"], out, "complete")
                keep()
        async with Browser(out / "downloads") as cdp:
            res.setdefault("browser", cdp.browser)
            for name, path in files.items():
                if name == "complete" or (only is not None and name not in only):
                    continue
                try:
                    res["opens"][name] = await open_file(cdp, args.url, path, out, name)
                except RuntimeError as err:
                    res["opens"][name] = {"file": path.name, "probeError": str(err)[:600], "dialogs": [], "notices": [], "step": {"worksheet": False, "head": ""}}
                    print(f"{name}: {err}", flush=True)
                keep()
        again = [name for name in files if (out / f"{name}.resaved.json").exists() and (only is None or name in only)
                 and [d for d in (res["opens"].get(name) or {}).get("dialogs") or [] if d.get("title") != "Draft assessment"]]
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
            for name in ("complete", "curve-changed"):
                if name not in files:
                    continue
                try:
                    res.setdefault("offline", {})[name] = await open_file(cdp, args.url, files[name], out, f"offline.{name}", read=False, resave=False)
                except RuntimeError as err:
                    res.setdefault("offline", {})[name] = {"probeError": str(err)[:600], "dialogs": [], "notices": [], "step": {"worksheet": False, "head": ""}}
                    print(f"{name} (offline): {err}", flush=True)
                keep()
    if args.race and "draft" in files:
        async with Browser(out / "downloads") as cdp:
            try:
                res["race"] = await race(cdp, args.url, args.race, files["draft"], out)
            except RuntimeError as err:
                res["race"] = {"said": f"not run: {str(err)[:400]}"}
                print(f"race: {err}", flush=True)
            keep()
    res["checks"] = checks(res)
    keep()
    counted = [c for c in res["checks"] if c.get("kind") != "observation"]
    ran = [c for c in counted if c["passed"] is not None]
    passed = sum(1 for c in ran if c["passed"])
    for c in res["checks"]:
        word = ("seen" if c["passed"] else "SEEN OTHERWISE") if c.get("kind") == "observation" else "pass" if c["passed"] else "not run" if c["passed"] is None else "FAIL"
        print(f"{word}  {c['id']}  {c['what']}  [{c['detail'][:200]}]", flush=True)
    print(f"{passed} of {len(ran)} checks passed ({len(counted) - len(ran)} not run, {len(res['checks']) - len(counted)} read out and not counted); results in {out}", flush=True)
    return 0 if passed == len(ran) else 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--url", default=LIVE, help="the app's address (default: the published one)")
    ap.add_argument("--out", default=str(HERE / "dist" / "deep-reopen"))
    ap.add_argument("--site", type=ep._where, default=(43.68913, -72.255669, 16), help="LAT,LON,ZOOM of the site (clicked at that point)")
    ap.add_argument("--partial", default="northeastern-highlands@v1", help="a version of the site's assessment that covers fewer than 20 functions ('' for none)")
    ap.add_argument("--draft", default="northeastern-highlands@v5", help="a Draft version of the site's assessment ('' for none)")
    ap.add_argument("--files", default="", help="a folder of an earlier run: its saved files and readings, with no new site")
    ap.add_argument("--only", default="", help="open only these files (names without .json, comma separated)")
    ap.add_argument("--pdf", action="store_true", help="also keep each report's PDF")
    ap.add_argument("--no-open", action="store_true", help="make the files only")
    ap.add_argument("--no-reopen", action="store_true", help="do not open the files Save wrote a second time")
    ap.add_argument("--offline", action="store_true", help="also open the saved file and one with a curve changed with the data host out of reach")
    ap.add_argument("--race", type=ep._where, default=None, help="LAT,LON,ZOOM of a site only a Draft covers: the Draft's file is opened while the page looks that site up")
    ap.add_argument("--port", type=int, default=9353, help="the browser's DevTools port")
    sys.exit(asyncio.run(run(ap.parse_args())))
