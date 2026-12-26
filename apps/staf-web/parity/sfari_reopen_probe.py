"""A SFARI assessment edited, saved and reopened in the web app, driven in a browser (River Suite stream
checks S10 to S12, as far as a web tool has them: whose a scenario's entries and photos are, whether the
saved file travels, and what Save leaves on the page).

What a person does, in headless Edge, against the app at ``--url`` (the published one by default):

1. ``--site LAT,LON,ZOOM`` picks and delineates a public test site with the app's own Identify and
   Delineate and goes on to the Assessment step, where the desktop evidence is pulled. It rates four
   metrics in five (one of them Not Applicable), scores seventeen functions (one of them zero, some by
   accepting the suggestion) and leaves three blank, writes a metric note and a function note, adds a
   photo, adds a scenario started from Existing Conditions (two scores and a rating changed, a photo of
   its own) and a blank one (two functions scored), reads the worksheet and the report of each scenario,
   and presses Save. ``--files DIR`` takes the file and the readings of an earlier run in their place.
2. It opens the saved file on a new page and reads everything again, saves once more, and compares.
3. On another new page it opens the saved file and edits: a scenario copied from Existing Conditions and
   a blank one, an edit on each side of the copy, a score given to a blank function and taken back, New
   and Delete scenario asked and cancelled, Save, and whether the page would warn before it is left at
   each point.
4. From the saved file it writes files no tool writes: a rating that is no rating, a rating in another
   case, a note that is a number, a note that is an object, a function's note that is a list, photos that
   are no list, a metric's record that is a word, entries for a metric and for functions SFARI does not
   have, a blank plan padded with such functions until twenty are scored, a score that is no whole
   number, desktop evidence that is no record, evidence written as markup, a suggestion that is no
   rating, the site's latitude as text, a scenario whose entries are a word, keys SFARI does not write,
   the same work as a file from before the shared format, the same work written out by another program,
   an evidence link to another web host and a photo kept outside the file.
5. It opens each of them on a new page, records every notice and dialog the page raised and whether a
   person could see it, visits every function of every scenario, opens the report, and saves again.
6. It opens each file that Save wrote after a dialog: what Open put right or left out is said once.
7. ``--offline`` opens the saved file in a browser that cannot reach the data host.

Writes ``probe.json``, the files, the reports and screenshots into ``--out`` (default
``dist/sfari-reopen``, ignored by git).

    .venv\\Scripts\\python apps/staf-web/parity/sfari_reopen_probe.py [--url URL] [--out DIR]
        [--site 43.68913,-72.255669,16] [--files DIR] [--only NAMES] [--skip NAMES] [--pdf] [--offline] [--port N]
"""
from __future__ import annotations

import argparse
import asyncio
import copy
import json
import shutil
import struct
import sys
import time
import urllib.parse
import zlib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import easi_reopen_probe as ep  # noqa: E402
from capture import BASIN_JS, CLICK_JS, CLOSE_JS, IDLE_JS, PICK_JS, STREAMS_JS, VIEW_JS  # noqa: E402
from easi_reopen_probe import Browser, Cdp, download, sha256, shot  # noqa: E402

HERE = Path(__file__).resolve().parents[1]
LIVE = "https://usace-wrises.github.io/staf/app"
TOOL = "sfari"
RATINGS = ("Strongly Agree", "Agree", "Neutral", "Disagree", "Strongly Disagree")
NOT_APPLICABLE = "Not Applicable"
EXISTING = "Existing Conditions"
COPY = "Reconnected reach"
BLANK = "Blank plan"

# what every page script below starts with: the worksheet's parts, and a move to a function's page
PRE = r"""
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="sfari"]');
  const flat = (e) => (e ? e.innerText.replace(/\s+/g, ' ').trim() : null);
  // (what is inside a closed menu is not drawn, and has no inner text: its text content is read)
  const plain = (e) => (e ? (e.textContent || '').replace(/\s+/g, ' ').trim() : null);
  const fire = (el, type) => el.dispatchEvent(new Event(type, { bubbles: true }));
  // (a control that keeps its place while it is hidden has a size, and is not seen)
  const seen = (el) => !!(el.offsetWidth || el.offsetHeight) && getComputedStyle(el).visibility !== 'hidden';
  const panelOf = () => document.getElementById('sfari-fn_panel');
  const go = async (i) => {
    const item = sec.querySelector('.sfari-nav-fn[data-idx="' + i + '"]');
    if (!item) return false;
    item.click();
    for (let k = 0; k < 60; k++) {
      await wait(50);
      const a = sec.querySelector('.sfari-nav-fn.active');
      if (a && a.getAttribute('data-idx') === String(i)) break;
    }
    await wait(110);
    return true;
  };
  const card = () => {
    const p = panelOf();
    const c = p.querySelector('.sfari-scorecard');
    const s = p.querySelector('input.sfari-fscore');
    const b = p.querySelector('.sfari-fscore-clear');
    const act = sec.querySelector('.sfari-nav-fn.active');
    const dot = act ? act.querySelector('.sfari-nav-dot') : null;
    return { fid: s ? s.getAttribute('data-fid') : null, head: flat(p.querySelector('.sfari-fn-name')), nav: flat(act),
      score: flat(p.querySelector('.sfari-fscore-num')), band: flat(p.querySelector('.sfari-fscore-band')),
      unset: c ? c.classList.contains('unset') : null, slider: s ? s.value : null,
      clear: b ? { shown: seen(b), text: (b.textContent || '').trim(), label: b.getAttribute('aria-label') || '' } : null,
      footRated: flat(p.querySelector('.sfari-foot-rated')), footScore: flat(p.querySelector('.sfari-foot-score')),
      dot: dot ? dot.style.background : '' };
  };
  const railOf = () => {
    const rail = document.getElementById('sfari-rollup_rail');
    const bars = {}, chips = {};
    if (rail) rail.querySelectorAll('.easi-bar-row').forEach((b) => { bars[flat(b.querySelector('.easi-bar-label'))] = flat(b.querySelector('.easi-bar-val')); });
    if (rail) rail.querySelectorAll('.sfari-cat-chip').forEach((c) => { chips[flat(c.querySelector('.lab'))] = flat(c.querySelector('.val')); });
    return { index: rail ? flat(rail.querySelector('.sfari-eci')) : null, indexLabel: rail ? flat(rail.querySelector('.sfari-eci-lbl')) : null, bars, chips,
      progress: rail ? flat(rail.querySelector('.sfari-progress')) : null, delta: flat(sec.querySelector('.staf-scen-delta')),
      reportPrimary: rail ? !!rail.querySelector('.sfari-rollup-report.primary') : null };
  };
"""

# the worksheet's text once the desktop evidence is in (null while it is being pulled)
SHEET_JS = r"""(() => {
  const html = document.documentElement;
  if (html.classList.contains('shiny-busy')) return null;
  if (document.getElementById('shiny-notification-pull')) return null;
  const ws = document.getElementById('sfari-worksheet');
  const text = ws ? ws.innerText.trim() : '';
  return text ? text.length + ':' + text.slice(0, 160) : '';
})()"""

# the worksheet as a person reads it: the scenario, the rail, and each function's page in turn
STATE_JS = "(async () => {" + PRE + r"""
  const out = Object.assign({ scenario: flat(sec.querySelector('.staf-scen-name')),
    scenarios: [...sec.querySelectorAll('.staf-scen-item')].map((e) => ({ id: e.getAttribute('data-sc-id'),
      name: plain(e.querySelector('.staf-scen-item-name')), active: e.classList.contains('active') })) }, railOf(), { functions: [] });
  const n = sec.querySelectorAll('.sfari-nav-fn').length;
  for (let i = 0; i < n; i++) {
    await go(i);
    const p = panelOf();
    const ta = p.querySelector('textarea.sfari-fn-note');
    const fn = Object.assign({ i }, card(), { count: flat(p.querySelector('.sfari-sec-count')), suggest: flat(p.querySelector('.sfari-suggest-line')),
      note: ta ? ta.value : null, metrics: [] });
    p.querySelectorAll('.staf-metric[data-metric]').forEach((row) => {
      const sel = row.querySelector('select.sfari-likert-select');
      const note = row.querySelector('textarea.sfari-metric-note');
      const use = row.querySelector('.sfari-suggest-chip');
      fn.metrics.push({ mid: row.getAttribute('data-metric'), name: flat(row.querySelector('.staf-metric-name')), rating: sel ? sel.value : null,
        note: note ? note.value : null, photos: row.querySelectorAll('.sfari-thumb-wrap').length,
        photoSrc: [...row.querySelectorAll('.sfari-thumb-wrap img')].map((im) => (im.getAttribute('src') || '').slice(0, 32) + ':' + (im.getAttribute('src') || '').length),
        tag: flat(row.querySelector('.staf-ev-tag')), evidence: flat(row.querySelector('.staf-ev-val')),
        suggested: flat(row.querySelector('.staf-suggest b')), use: use ? use.getAttribute('data-val') : null,
        links: [...row.querySelectorAll('.staf-metric-ev a')].map((a) => a.getAttribute('href')) });
    });
    out.functions.push(fn);
  }
  if (n) await go(0);
  await wait(200);
  return JSON.stringify(out);
})()"""

# four metrics in five rated (one Not Applicable), seventeen functions scored (one zero, some from the
# suggestion), three left blank, a metric note and a function note: the same entries each run
FILL_JS = "(async () => {" + PRE + r"""
  const RATINGS = ['Strongly Agree', 'Agree', 'Neutral', 'Disagree', 'Strongly Disagree'];
  const n = sec.querySelectorAll('.sfari-nav-fn').length;
  const made = { functions: n, ratings: 0, na: null, unrated: [], scores: {}, blank: [], zero: null, accepted: [], notes: {} };
  let k = 0;
  for (let i = 0; i < n; i++) {
    await go(i);
    const p = panelOf();
    const rows = [...p.querySelectorAll('.staf-metric[data-metric]')];
    for (let r = 0; r < rows.length; r++) {
      const sel = rows[r].querySelector('select.sfari-likert-select');
      const mid = rows[r].getAttribute('data-metric');
      if (made.na === null && i === 2 && r === rows.length - 1) {
        sel.value = 'Not Applicable';
        fire(sel, 'change');
        made.na = mid; made.ratings++; k++;
        await wait(40);
        continue;
      }
      if (k % 5 === 4) { made.unrated.push(mid); k++; continue; }
      const val = RATINGS[k % RATINGS.length];
      sel.value = val;
      fire(sel, 'change');
      made.ratings++;
      k++;
      await wait(40);
    }
    if (i === 0 && rows.length) {
      const ta = rows[0].querySelector('textarea.sfari-metric-note');
      ta.value = 'Measured at the downstream riffle.';
      fire(ta, 'input');
      made.notes.metric = rows[0].getAttribute('data-metric');
      await wait(550);
    }
    const slider = p.querySelector('input.sfari-fscore');
    const fid = slider.getAttribute('data-fid');
    if ([3, 11, 17].includes(i)) made.blank.push(fid);
    else if (i === 6) {
      slider.value = '0'; fire(slider, 'input'); fire(slider, 'change');
      made.scores[fid] = 0; made.zero = fid;
    } else if (i % 3 === 0) {
      await wait(200);
      const acc = panelOf().querySelector('.sfari-accept');
      if (acc) { acc.click(); await wait(150); made.scores[fid] = Number(slider.value); made.accepted.push(fid); }
      else { slider.value = '7'; fire(slider, 'input'); fire(slider, 'change'); made.scores[fid] = 7; }
    } else {
      const v = (i * 7 + 3) % 16;
      slider.value = String(v); fire(slider, 'input'); fire(slider, 'change');
      made.scores[fid] = v;
    }
    if (i === 1) {
      const ta = p.querySelector('textarea.sfari-fn-note');
      ta.value = 'Scored below the suggestion: the left bank is armored.';
      fire(ta, 'input');
      made.notes.fn = fid;
      await wait(550);
    }
    await wait(80);
  }
  await go(0);
  await wait(500);
  return JSON.stringify(made);
})()"""

GO_JS = "(async (i) => {" + PRE + r"""
  return await go(i);
})"""

# a function's page: its score card, the rail beside it and its note
CARD_JS = "(async (i) => {" + PRE + r"""
  if (!(await go(i))) return null;
  const ta = panelOf().querySelector('textarea.sfari-fn-note');
  return JSON.stringify({ card: card(), rail: railOf(), note: ta ? ta.value : null });
})"""

# the slider moved to a value (to ``other`` when it stands there already), as a drag ends
SCORE_JS = "(async (i, value, other) => {" + PRE + r"""
  if (!(await go(i))) return null;
  const s = panelOf().querySelector('input.sfari-fscore');
  if (!s) return null;
  const c = panelOf().querySelector('.sfari-scorecard');
  const from = c && c.classList.contains('unset') ? null : Number(s.value);
  const to = from === value && other !== null && other !== undefined ? other : value;
  s.value = String(to);
  fire(s, 'input'); fire(s, 'change');
  await wait(350);
  return JSON.stringify({ fid: s.getAttribute('data-fid'), i, from, to });
})"""

# the score card's control that takes a score back, pressed (if the page has one)
CLEAR_JS = "(async (i) => {" + PRE + r"""
  if (!(await go(i))) return null;
  const b = panelOf().querySelector('.sfari-fscore-clear');
  if (!b) return JSON.stringify({ control: false });
  const shown = seen(b);
  const text = (b.textContent || '').trim();
  if (shown) b.click();
  await wait(450);
  return JSON.stringify({ control: true, shown, text });
})"""

# the slider of a function's score card: where it is on the page, brought into view
SLIDER_AT_JS = "(async (i) => {" + PRE + r"""
  if (!(await go(i))) return null;
  const c = panelOf().querySelector('.sfari-scorecard');
  const s = c ? c.querySelector('input.sfari-fscore') : null;
  if (!s) return null;
  c.scrollIntoView({ block: 'center' });
  await wait(350);
  const r = s.getBoundingClientRect();
  return JSON.stringify({ x: r.left, y: r.top + r.height / 2, w: r.width, value: Number(s.value), unset: c.classList.contains('unset') });
})"""


# the score card as it stands, and the rail's count: read with no step to the function (a step draws its
# page again from what the worksheet holds)
SHOWN_JS = "(() => {" + PRE + r"""
  const c = panelOf().querySelector('.sfari-scorecard');
  if (!c) return null;
  const txt = (q) => { const e = c.querySelector(q); return e ? e.textContent.trim() : null; };
  const foot = panelOf().querySelector('.sfari-foot-score');
  return JSON.stringify({ card: { score: txt('.sfari-fscore-num'), band: txt('.sfari-fscore-band'), unset: c.classList.contains('unset'),
    footScore: foot ? foot.textContent.trim() : null }, rail: railOf() });
})()"""


async def mouse(cdp: Cdp, xs: list, y: float) -> None:
    """The mouse pressed at the first place, moved through the others and let go at the last, as a person
    presses or drags (the browser's own events, not a script's)."""
    await cdp.call("Input.dispatchMouseEvent", type="mouseMoved", x=xs[0], y=y)
    await cdp.call("Input.dispatchMouseEvent", type="mousePressed", x=xs[0], y=y, button="left", clickCount=1)
    for x in xs[1:]:
        await asyncio.sleep(0.15)
        await cdp.call("Input.dispatchMouseEvent", type="mouseMoved", x=x, y=y, button="left", buttons=1)
    await asyncio.sleep(0.15)
    await cdp.call("Input.dispatchMouseEvent", type="mouseReleased", x=xs[-1], y=y, button="left", clickCount=1)
    await asyncio.sleep(0.8)


# a metric's rating changed (to ``other`` when it has that rating already)
RATE_JS = "(async (i, row, value, other) => {" + PRE + r"""
  if (!(await go(i))) return null;
  const r = panelOf().querySelectorAll('.staf-metric[data-metric]')[row];
  const sel = r ? r.querySelector('select.sfari-likert-select') : null;
  if (!sel) return null;
  const from = sel.value;
  sel.value = from === value ? other : value;
  fire(sel, 'change');
  await wait(300);
  return JSON.stringify({ mid: r.getAttribute('data-metric'), i, row, from, to: sel.value });
})"""

# Add a scenario: its name, and where it starts ('blank', a scenario's id, or the dialog's own choice)
ADD_JS = "(async (name, start) => {" + PRE + r"""
  const add = sec.querySelector('.staf-scen-link[data-sc-action="new"]');
  if (!add) return JSON.stringify({ error: 'no Add' });
  add.click();
  let field = null;
  for (let i = 0; i < 60 && !field; i++) { await wait(100); field = document.getElementById('sfari-staf_sc_name'); }
  if (!field) return JSON.stringify({ error: 'no dialog' });
  await wait(400);
  const from = document.getElementById('sfari-staf_sc_from');
  const hint = document.querySelector('.modal.show .staf-scen-hint');
  const res = { hint: hint ? hint.textContent.trim() : '', choices: from ? [...from.options].map((o) => [o.value, o.textContent.trim()]) : [],
    offered: from ? from.value : null };
  if (from && start) { from.value = start; fire(from, 'change'); }
  field.value = name;
  fire(field, 'input'); fire(field, 'change');
  document.getElementById('sfari-staf_sc_save').click();
  for (let i = 0; i < 60; i++) { await wait(100); if (!document.querySelector('.modal.show') && !document.querySelector('.modal-backdrop')) break; }
  await wait(450);
  res.shown = flat(sec.querySelector('.staf-scen-name'));
  return JSON.stringify(res);
})"""

SWITCH_JS = ep.SWITCH_JS.replace('data-staf-tool="easi"', 'data-staf-tool="sfari"')

# the report opened from the rail, once its text stands still (false when it did not open in 20 seconds)
OPEN_REPORT_JS = r"""(async () => {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const sec = document.querySelector('.staf-section[data-staf-tool="sfari"]');
  const b = sec.querySelector('[data-report="1"]');
  if (!b) return false;
  b.click();
  let last = -1, same = 0;
  for (let i = 0; i < 100 && same < 5; i++) {
    await wait(200);
    const m = document.querySelector('.modal.show #sfari-report');
    const n = m ? m.innerText.length : -1;
    same = n > 0 && n === last ? same + 1 : 0;
    last = n;
  }
  return same >= 5;
})()"""

# New pressed, what it asks read, and Cancel
NEW_ASK_JS = "(async () => {" + PRE + r"""
  const b = document.getElementById('sfari-nav_new');
  if (!b) return JSON.stringify({ error: 'no New' });
  b.click();
  let m = null;
  for (let i = 0; i < 40 && !m; i++) { await wait(100); m = document.querySelector('.modal.show'); }
  if (!m) return JSON.stringify({ asked: false });
  await wait(450);
  const out = { asked: true, title: ((m.querySelector('.modal-title') || {}).textContent || '').trim(), text: flat(m.querySelector('.modal-body')),
    buttons: [...m.querySelectorAll('.modal-footer button, .modal-footer a')].map((x) => x.textContent.trim()) };
  const cancel = [...m.querySelectorAll('.modal-footer button')].find((x) => x.textContent.trim() === 'Cancel');
  if (cancel) cancel.click();
  for (let i = 0; i < 60; i++) { await wait(100); if (!document.querySelector('.modal.show') && !document.querySelector('.modal-backdrop')) break; }
  await wait(300);
  return JSON.stringify(out);
})()"""

# the shown scenario's Edit, then Delete scenario, what it asks read, and Cancel
DELETE_ASK_JS = "(async () => {" + PRE + r"""
  const edit = sec.querySelector('.staf-scen-link[data-sc-action="edit"]');
  if (!edit) return JSON.stringify({ error: 'no Edit' });
  edit.click();
  let del = null;
  for (let i = 0; i < 40 && !del; i++) { await wait(100); del = document.querySelector('.modal.show [data-sc-action="delete"]'); }
  if (!del) return JSON.stringify({ offered: false });
  await wait(400);
  del.click();
  let m = null;
  for (let i = 0; i < 50; i++) {
    await wait(100);
    m = document.querySelector('.modal.show');
    if (m && ((m.querySelector('.modal-title') || {}).textContent || '').trim() === 'Delete scenario') break;
    m = null;
  }
  if (!m) return JSON.stringify({ offered: true, asked: false });
  await wait(400);
  const out = { offered: true, asked: true, title: 'Delete scenario', text: flat(m.querySelector('.modal-body')),
    buttons: [...m.querySelectorAll('.modal-footer button, .modal-footer a')].map((x) => x.textContent.trim()) };
  const cancel = [...m.querySelectorAll('.modal-footer button')].find((x) => x.textContent.trim() === 'Cancel');
  if (cancel) cancel.click();
  for (let i = 0; i < 60; i++) { await wait(100); if (!document.querySelector('.modal.show') && !document.querySelector('.modal-backdrop')) break; }
  await wait(300);
  return JSON.stringify(out);
})()"""

# whether the page would ask before it is left (the leave-page guard answers a beforeunload)
GUARD_JS = "(() => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented; })()"

# the scenario shown and the rail beside the worksheet
RAIL_JS = "(() => {" + PRE + r"""
  return JSON.stringify(Object.assign({ scenario: flat(sec.querySelector('.staf-scen-name')) }, railOf()));
})()"""

STEP_JS = r"""(() => {
  const sec = document.querySelector('.staf-section[data-staf-tool="sfari"]');
  const head = sec.querySelector('.easi-leftpane .easi-pane-head');
  const ws = document.getElementById('sfari-worksheet');
  const drawn = sec.querySelectorAll('.leaflet-overlay-pane path, .leaflet-marker-pane img').length;
  return JSON.stringify({ head: head ? head.textContent.replace(/\s+/g, ' ').trim() : '', worksheet: !!(ws && ws.innerText.trim()), drawn });
})()"""

# Get Forms opened: the links its desktop metrics list holds, then closed
FORMS_LINKS_JS = "(async () => {" + PRE + r"""
  const b = sec.querySelector('[data-desktop-metrics]');
  if (!b) return null;
  b.click();
  let t = null;
  for (let i = 0; i < 60 && !t; i++) { await wait(100); t = document.querySelector('.modal.show #sfari-desktop-metrics'); }
  if (!t) return JSON.stringify({ opened: false });
  await wait(400);
  const links = [...t.querySelectorAll('a[href]')].map((a) => ({ text: a.textContent.trim(), href: a.getAttribute('href') }));
  const close = document.querySelector('.modal.show [data-bs-dismiss="modal"]');
  if (close) close.click();
  for (let i = 0; i < 60; i++) { await wait(100); if (!document.querySelector('.modal.show') && !document.querySelector('.modal-backdrop')) break; }
  await wait(300);
  return JSON.stringify({ opened: true, links });
})()"""


def _png(path: Path, w: int = 96, h: int = 64, seed: int = 0) -> None:
    """A small picture, the same each run."""
    raw = bytearray()
    for y in range(h):
        raw.append(0)
        for x in range(w):
            raw += bytes(((x * 2 + seed * 17) % 256, (y * 3 + seed * 5) % 256, (x + y + seed * 11) % 256))

    def chunk(tag: bytes, data: bytes) -> bytes:
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

    path.write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0))
                     + chunk(b"IDAT", zlib.compress(bytes(raw), 9)) + chunk(b"IEND", b""))


async def start(cdp: Cdp, url: str) -> None:
    """The SFARI page, loaded and at rest, with the watcher in it."""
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
    """The worksheet's text once it has stood still for three seconds with the evidence in."""
    last, same, t0 = None, 0, time.monotonic()
    while time.monotonic() - t0 < most:
        await asyncio.sleep(0.5)
        text = await cdp.js(SHEET_JS)
        same = same + 1 if text == last and text is not None else 0
        last = text
        if same >= 6 and time.monotonic() - t0 >= least:
            break
    return last


async def add_photo(cdp: Cdp, idx: int, row: int, path: Path) -> dict:
    """A picture chosen for a metric through its own file input, as a person picks one."""
    await cdp.js(f"{GO_JS}({idx})")
    mid = await cdp.js("(() => { const rows = document.getElementById('sfari-fn_panel').querySelectorAll('.staf-metric[data-metric]'); "
                       f"const r = rows[Math.min({row}, rows.length - 1)]; return r ? r.getAttribute('data-metric') : null; }})()")
    if not mid:
        return {"error": "no metric row"}
    count = f"document.querySelectorAll('#sfari-fn_panel .staf-metric[data-metric=\"{mid}\"] .sfari-thumb-wrap').length"
    before = await cdp.js(count)
    doc = await cdp.call("DOM.getDocument", depth=0)
    node = await cdp.call("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector=f'#sfari-fn_panel input.sfari-photo[data-mid="{mid}"]')
    if not node.get("nodeId"):
        return {"error": "no photo input", "mid": mid}
    await cdp.call("DOM.setFileInputFiles", files=[str(path.resolve())], nodeId=node["nodeId"])
    after = before
    for _ in range(100):
        await asyncio.sleep(0.1)
        after = await cdp.js(count)
        if after > before:
            break
    await asyncio.sleep(0.6)
    return {"mid": mid, "function": idx, "file": path.name, "thumbsBefore": before, "thumbsAfter": after}


async def read_scenarios(cdp: Cdp, out: Path, stem: str, report: bool = True, pdf: bool = False) -> dict:
    """Each scenario shown in turn: the worksheet as read, and the report's text, CSV and GeoJSON."""
    first = json.loads(await cdp.js(STATE_JS))
    shown = first["scenario"]
    ids = [s["id"] for s in first["scenarios"]] or [None]
    res: dict = {"shown": shown, "order": [s["name"] for s in first["scenarios"]], "scenarios": {}}
    for sid in ids:
        if sid is not None:
            await cdp.js(f"{SWITCH_JS}({json.dumps(sid)})")
        st = json.loads(await cdp.js(STATE_JS))
        rec: dict = {"id": sid, "state": st}
        # (the report asks for a scored function: with none it says so and does not open)
        if report and not str(st.get("progress") or "").startswith("0 /"):
            if await cdp.js(OPEN_REPORT_JS):
                d = json.loads(await cdp.js(ep.DIALOG_JS) or "null") or {}
                rec["reportTitle"] = d.get("title", "")
                rec["reportText"] = d.get("text", "")
                (out / f"{stem}.{sid or 'only'}.report.txt").write_text(rec["reportText"], encoding="utf-8", newline="\n")
                got = await download(cdp, "sfari-dl_csv")
                if "bytes" in got:
                    rec["csvSha256"] = sha256(got["bytes"])
                    rec["csvName"] = got["filename"]
                    rec["csvSummary"] = ep._summary(got["bytes"].decode("utf-8-sig"))
                    (out / f"{stem}.{sid or 'only'}.report.csv").write_bytes(got["bytes"])
                else:
                    rec["csvError"] = got.get("error")
                got = await download(cdp, "sfari-dl_geojson")
                if "bytes" in got:
                    rec["geojsonSha256"] = sha256(got["bytes"])
                    try:
                        feats = json.loads(got["bytes"].decode("utf-8")).get("features") or []
                        props = dict((feats[-1] if feats else {}).get("properties") or {})
                        rec["geojson"] = {"ecosystem_condition_index": props.get("ecosystem_condition_index"),
                                          "scored": sum(1 for k, v in props.items() if "-" in k and v is not None)}
                    except ValueError:
                        rec["geojson"] = None
                    (out / f"{stem}.{sid or 'only'}.report.geojson").write_bytes(got["bytes"])
                else:
                    rec["geojsonError"] = got.get("error")
                if pdf and sid == ids[0]:
                    got = await download(cdp, "sfari-dl_pdf")
                    if "bytes" in got:
                        rec["pdfName"] = got["filename"]
                        rec["pdfBytes"] = len(got["bytes"])
                        (out / f"{stem}.{sid or 'only'}.report.pdf").write_bytes(got["bytes"])
                    else:
                        rec["pdfError"] = got.get("error")
                await cdp.js(CLOSE_JS)
            else:
                rec["reportError"] = "the report did not open"
                await cdp.js(CLOSE_JS)
        res["scenarios"][st["scenario"] or "only"] = rec
    back = next((s["id"] for s in first["scenarios"] if s["name"] == shown), None)
    if back is not None:
        await cdp.js(f"{SWITCH_JS}({json.dumps(back)})")
    return res


def _sid(state: dict, name: str) -> str | None:
    return next((s["id"] for s in state.get("scenarios", []) if s["name"] == name), None)


async def make(cdp: Cdp, url: str, args, out: Path) -> dict:
    """A site picked and delineated as a person does it, its assessment entered, and the file saved."""
    lat, lon, zoom = args.site
    await start(cdp, url)
    res: dict = {"where": [lat, lon, zoom], "build": json.loads(await cdp.js(ep.BUILD_JS))}
    stats0 = json.loads(await cdp.js(ep.STATS_JS) or "null")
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
    await cdp.js("document.getElementById('sfari-delineate').click()")
    head, end = None, time.monotonic() + 600
    while time.monotonic() < end and head is None:
        await asyncio.sleep(2.0)
        head = await cdp.js(BASIN_JS)
    res["basin"] = head
    print(f"site: delineate says {head!r}", flush=True)
    if not head or head.startswith("error"):
        raise RuntimeError(f"the site was not delineated: {head}")
    # the source of the desktop evidence is found before the step can be left
    for _ in range(240):
        await asyncio.sleep(0.5)
        if await cdp.js("(() => { const b = document.getElementById('sfari-to_review'); return !!b && !b.disabled; })()") and await cdp.js(PICK_JS) is not None:
            break
    await asyncio.sleep(2.0)
    await cdp.js("document.getElementById('sfari-to_review').click()")
    text = await settle(cdp, least=10.0, most=900.0)
    if not text:
        raise RuntimeError("the worksheet did not show")
    res["siteReads"] = ep._delta(stats0, json.loads(await cdp.js(ep.STATS_JS) or "null"))
    res["filled"] = json.loads(await cdp.js(FILL_JS))
    f = res["filled"]
    print(f"site: {f['ratings']} ratings ({len(f['unrated'])} left), {len(f['scores'])} scores, {len(f['blank'])} blank, zero {f['zero']}", flush=True)
    _png(out / "photo-1.png", seed=1)
    res["photo"] = await add_photo(cdp, 0, 1, out / "photo-1.png")
    await shot(cdp, out / "as-saved.entered.png")
    # an alternative started from Existing Conditions: two scores and a rating changed, a photo of its own
    res["added"] = json.loads(await cdp.js(f"{ADD_JS}({json.dumps(COPY)}, null)"))
    res["changed"] = {"scores": [json.loads(x) for x in [await cdp.js(f"{SCORE_JS}(0, 13, 5)"), await cdp.js(f"{SCORE_JS}(9, 12, 4)")] if x],
                      "rating": json.loads(await cdp.js(f"{RATE_JS}(4, 0, {json.dumps('Strongly Agree')}, {json.dumps('Disagree')})") or "null")}
    _png(out / "photo-2.png", seed=7)
    res["photo2"] = await add_photo(cdp, 5, 0, out / "photo-2.png")
    # a blank one, with two functions scored
    res["addedBlank"] = json.loads(await cdp.js(f"{ADD_JS}({json.dumps(BLANK)}, {json.dumps('blank')})"))
    res["blankScores"] = [json.loads(x) for x in [await cdp.js(f"{SCORE_JS}(2, 9, null)"), await cdp.js(f"{SCORE_JS}(14, 4, null)")] if x]
    print(f"site: scenarios {res['added'].get('shown')!r} and {res['addedBlank'].get('shown')!r}", flush=True)
    # saved on the first alternative
    state = json.loads(await cdp.js(STATE_JS))
    sid = _sid(state, COPY)
    if sid:
        await cdp.js(f"{SWITCH_JS}({json.dumps(sid)})")
    res["before"] = await read_scenarios(cdp, out, "as-saved.before", pdf=args.pdf)
    got = await download(cdp, "sfari-save_session")
    if "bytes" not in got:
        raise RuntimeError(f"Save made no file: {got}")
    (out / "as-saved.json").write_bytes(got["bytes"])
    res["file"] = {"name": "as-saved.json", "savedAs": got["filename"], "bytes": len(got["bytes"]), "sha256": sha256(got["bytes"])}
    res["errors"] = cdp.errors()
    print(f"site: saved {len(got['bytes'])} bytes as {got['filename']!r}, shown {res['before']['shown']!r}", flush=True)
    return res


def _unstamped(data: bytes) -> bytes:
    """A saved file without the line that holds its time."""
    return b"\n".join(line for line in data.split(b"\n") if not line.lstrip().startswith(b'"savedAt"'))


def _state(doc: dict, name: str) -> dict:
    """A scenario's entries in a saved file, by its name ({} when it has none that are an object)."""
    for item in (doc.get("scenarios") or {}).get("items") or []:
        if isinstance(item, dict) and (item.get("name") == name or (name == EXISTING and item.get("id") == "existing")):
            st = item.get("state")
            return st if isinstance(st, dict) else {}
    return {}


def _file_facts(doc: dict) -> dict:
    """What a saved file holds, in counts."""
    out: dict = {"active": (doc.get("scenarios") or {}).get("active"), "scenarios": {}, "keys": sorted(doc),
                 "toolDataKeys": sorted(doc.get("toolData") or {}), "evidence": len((doc.get("toolData") or {}).get("evidence") or {})}
    for item in (doc.get("scenarios") or {}).get("items") or []:
        if not isinstance(item, dict):
            continue
        st = item.get("state") if isinstance(item.get("state"), dict) else {}
        fs = st.get("function_scores") if isinstance(st.get("function_scores"), dict) else {}
        ms = st.get("metric_scores") if isinstance(st.get("metric_scores"), dict) else {}
        out["scenarios"][str(item.get("name"))] = {
            "stateKeys": sorted(st), "functionRecords": len(fs),
            "scored": sum(1 for v in fs.values() if isinstance(v, dict) and v.get("score") is not None),
            "metricRecords": len(ms), "rated": sum(1 for v in ms.values() if isinstance(v, dict) and v.get("likert")),
            "photos": sum(len(v["photos"]) for v in ms.values() if isinstance(v, dict) and isinstance(v.get("photos"), list)),
            "odd": sorted(k for k in list(fs) + list(ms) if k.startswith("no-such"))}
    return out


def variants(saved: dict, order: list) -> dict:
    """Files no tool writes, each with one thing changed in the saved one; and what was changed.
    ``order``: the functions' ids as the worksheet lists them."""
    out: dict = {}
    what: dict = {}

    def make(name: str, said: str) -> dict:
        d = copy.deepcopy(saved)
        out[name] = d
        what[name] = said
        return d

    ex = _state(saved, EXISTING)
    ms, fs = ex.get("metric_scores") or {}, ex.get("function_scores") or {}
    rated = [m for m, v in ms.items() if isinstance(v, dict) and v.get("likert") in RATINGS]
    scored = [f for f in order if isinstance(fs.get(f), dict) and fs[f].get("score") is not None]
    blank = [f for f in order if not (isinstance(fs.get(f), dict) and fs[f].get("score") is not None)]
    with_photo = [m for m, v in ms.items() if isinstance(v, dict) and v.get("photos")]
    ev = (saved.get("toolData") or {}).get("evidence") or {}
    good = [m for m, e in ev.items() if isinstance(e, dict) and e.get("status") == "ok" and e.get("value_text")]
    suggesting = [m for m in good if isinstance(ev[m].get("suggested_likert"), str) and ev[m]["suggested_likert"]]
    if len(rated) < 5 or len(scored) < 6 or not good:
        raise RuntimeError(f"the saved file is too thin to change: {len(rated)} ratings, {len(scored)} scores, {len(good)} evidence records")

    d = make("rating-not-a-rating", f"a metric's rating is a word that is no rating ({rated[0]}: \"Maybe\")")
    _state(d, EXISTING)["metric_scores"][rated[0]]["likert"] = "Maybe"

    d = make("rating-other-case", f"a metric's rating is written in small letters ({rated[1]}: {ms[rated[1]]['likert'].lower()!r})")
    _state(d, EXISTING)["metric_scores"][rated[1]]["likert"] = ms[rated[1]]["likert"].lower()

    d = make("metric-note-number", f"a metric's note is a number, on a function's page that Open does not show first ({rated[-1]})")
    _state(d, EXISTING)["metric_scores"][rated[-1]]["note"] = 5

    d = make("metric-note-object", f"a metric's note is an object, on the function's page that Open shows first ({rated[0]})")
    _state(d, EXISTING)["metric_scores"][rated[0]]["note"] = {"a": 1}

    d = make("function-note-list", f"a function's note is a list ({scored[5]})")
    _state(d, EXISTING)["function_scores"][scored[5]]["note"] = ["x"]

    if with_photo:
        d = make("photos-not-a-list", f"a metric's photos are a word where SFARI writes a list ({with_photo[0]})")
        _state(d, EXISTING)["metric_scores"][with_photo[0]]["photos"] = "p1"

        d = make("photo-outside", f"a metric's photo is an address outside the file ({with_photo[0]})")
        _state(d, EXISTING)["metric_scores"][with_photo[0]]["photos"][0]["uri"] = "https://example.org/photo.jpg"

    d = make("metric-record-word", f"a metric's whole record is a word ({rated[2]})")
    _state(d, EXISTING)["metric_scores"][rated[2]] = "Agree"

    d = make("unknown-metric", "an entry for a metric SFARI does not have (no-such-metric)")
    _state(d, EXISTING)["metric_scores"]["no-such-metric"] = {"likert": "Agree", "note": "kept?"}

    d = make("unknown-function-scored", f"an entry for a function SFARI does not have, scored 12, beside {len(scored)} scored functions")
    _state(d, EXISTING)["function_scores"]["no-such-function"] = {"score": 12, "note": ""}

    plan = _state(saved, BLANK).get("function_scores") or {}
    have = sum(1 for v in plan.values() if isinstance(v, dict) and v.get("score") is not None)
    if plan and have < 20:
        d = make("blank-plan-padded", f"the blank plan ({have} functions scored) holds {20 - have} more entries, each scored 10, for functions SFARI does not have")
        for k in range(20 - have):
            _state(d, BLANK)["function_scores"][f"no-such-function-{k + 1}"] = {"score": 10}

    d = make("score-not-whole", f"a function's score is 7.5 ({scored[0]})")
    _state(d, EXISTING)["function_scores"][scored[0]]["score"] = 7.5

    d = make("evidence-not-a-record", f"a metric's desktop evidence is a word ({good[0]})")
    d["toolData"]["evidence"][good[0]] = "x"

    d = make("evidence-as-markup", f"a metric's evidence text is an object written as markup ({good[-1]}), and a metric's note is markup written as text ({rated[3]})")
    # (an attribute's name has its underscores written as hyphens, so the handlers here have none)
    d["toolData"]["evidence"][good[-1]]["value_text"] = {"onmouseover": "window.easiInjected=1", "x><img src=x onerror=window.easiInjected=2>": "y",
                                                         "class": "staf-from-file"}
    _state(d, EXISTING)["metric_scores"][rated[3]]["note"] = '<img src=x onerror="window.easiInjected=3">'

    if suggesting:
        d = make("suggestion-not-a-rating", f"a metric's suggested rating is a word that is no rating ({suggesting[0]}: \"Maybe\")")
        d["toolData"]["evidence"][suggesting[0]]["suggested_likert"] = "Maybe"

    site = ((saved.get("delineation") or {}).get("delineation") or {})
    if site.get("snapped_lat") is not None:
        d = make("site-latitude-text", "the site's latitude is written as text")
        d["delineation"]["delineation"]["snapped_lat"] = str(site["snapped_lat"])

        d = make("site-longitude-gone", "the site has a latitude and no longitude")
        d["delineation"]["delineation"].pop("snapped_lon", None)

    if site.get("drainage_area_sqkm") is not None:
        d = make("site-drainage-text", "the site's drainage area is written as text")
        d["delineation"]["delineation"]["drainage_area_sqkm"] = str(site["drainage_area_sqkm"])

    d = make("entries-no-site", "the file holds its entries and no site")
    d["delineation"] = {}

    # what is no assessment at all, and what another tool saved: each chosen over an open assessment
    make("not-an-assessment", "a file that is no assessment at all: a GeoJSON collection, as a report writes one")
    out["not-an-assessment"] = {"type": "FeatureCollection", "features": []}
    make("easi-file", "a file EASI saved")
    out["easi-file"] = {"format": "staf-assessment", "formatVersion": 1, "tool": "EASI", "savedAt": saved.get("savedAt"), "delineation": {}, "toolData": {},
                        "scenarios": None}

    d = make("evidence-not-records", "the file's desktop evidence is a list, where SFARI writes a record for each metric")
    d["toolData"]["evidence"] = ["x"]

    # a file from before 2026-09-09, when SFARI had two metrics more
    d = make("retired-metrics", "an older file: entries for the two metrics SFARI had until 2026-09-09 (a rating, a note and a photo for one, a rating for the other)")
    old_ms = _state(d, EXISTING)["metric_scores"]
    old_ms["high-flow-dynamics-high-flow-velocity-shear-observed"] = {
        "likert": "Agree", "note": "Fast at the bend.", "photos": copy.deepcopy(ms[with_photo[0]]["photos"][:1]) if with_photo else []}
    old_ms["water-soil-quality-bank-and-floodplain-soil-condition"] = {"likert": "Disagree"}

    anchors = [a for a in ((saved.get("delineation") or {}).get("siteAnchor"), ((saved.get("delineation") or {}).get("ctx_inputs") or {}).get("siteAnchor"))
               if isinstance(a, dict) and isinstance(a.get("scoredReach"), dict) and isinstance(a["scoredReach"].get("comid"), int)]
    if anchors:
        d = make("reach-comid-text", "the COMID of the site's StreamCat reach is written as text")
        for a in (d["delineation"].get("siteAnchor"), (d["delineation"].get("ctx_inputs") or {}).get("siteAnchor")):
            if isinstance(a, dict) and isinstance(a.get("scoredReach"), dict) and a["scoredReach"].get("comid") is not None:
                a["scoredReach"]["comid"] = str(a["scoredReach"]["comid"])

    d = make("scenario-entries-word", f"the entries of {COPY!r} are a word")
    for item in d["scenarios"]["items"]:
        if item.get("name") == COPY:
            item["state"] = "lost"

    d = make("extra-keys", "keys SFARI does not write: at the top, in the tool data, in each scenario's entries, in a metric's and in a function's record")
    d["x_extra"] = {"at": "top"}
    d["toolData"]["x_extra"] = "tool data"
    for item in d["scenarios"]["items"]:
        if isinstance(item.get("state"), dict):
            item["state"]["x_extra"] = item.get("name")
    _state(d, EXISTING)["metric_scores"][rated[0]]["x_extra"] = "metric"
    _state(d, EXISTING)["function_scores"][scored[0]]["x_extra"] = "function"

    # the same work as a file from before the shared format: Existing Conditions' entries at the top,
    # with a scored and a blank function marked Not Applicable, as that format allowed
    old = {"schemaVersion": 1, "delineation": copy.deepcopy(saved.get("delineation") or {}),
           "evidence": copy.deepcopy(ev), "cross_section": copy.deepcopy((saved.get("toolData") or {}).get("cross_section")),
           "metric_scores": copy.deepcopy(ms), "function_scores": copy.deepcopy(fs), "scenarios": copy.deepcopy(saved.get("scenarios") or {})}
    for item in old["scenarios"].get("items") or []:
        if item.get("id") == "existing":
            item.pop("state", None)
    old["function_scores"][scored[1]]["na"] = True
    if blank:
        old["function_scores"].setdefault(blank[0], {})["na"] = True
    out["legacy-v1"] = old
    what["legacy-v1"] = f"the same work as a file from before the shared format, with {scored[1]} (scored) and {blank[0] if blank else 'no blank function'} marked Not Applicable"

    out["rewritten"] = saved
    what["rewritten"] = "the same work written out by another program: indented, its keys in alphabetical order"

    if len(good) > 2:
        d = make("link-other-host", f"a metric's evidence names a source at another web host ({good[1]})")
        d["toolData"]["evidence"][good[1]]["source_url"] = "https://example.org/data"
        d["toolData"]["evidence"][good[1]]["source"] = "Agency data portal"
    return {"files": out, "what": what}


async def open_file(cdp: Cdp, url: str, path: Path, out: Path, stem: str, read: bool = True, resave: bool = True, pdf: bool = False,
                    forms: bool = False, over: Path | None = None) -> dict:
    """The file opened through the header's Open on a new page; what the page said and shows. ``over``: a
    file opened first, so that the page holds an assessment when the other is chosen."""
    await start(cdp, url)
    res: dict = {"file": path.name, "sha256": sha256(path.read_bytes()), "build": json.loads(await cdp.js(ep.BUILD_JS))}
    if over is not None:
        doc = await cdp.call("DOM.getDocument", depth=0)
        node = await cdp.call("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector="#sfari-load_session")
        await cdp.call("DOM.setFileInputFiles", files=[str(over.resolve())], nodeId=node["nodeId"])
        last, same, began = None, 0, time.monotonic()
        while time.monotonic() - began < 240:
            await asyncio.sleep(0.5)
            if await cdp.js(ep.DIALOG_JS):
                await cdp.js(CLOSE_JS)
                same = 0
                continue
            text = await cdp.js(SHEET_JS)
            same = same + 1 if text == last and text else 0
            last = text
            if same >= 6 and time.monotonic() - began >= 7.0:
                break
        await asyncio.sleep(5.0)                    # its own notice is gone before the next file is chosen
        res["under"] = {"file": over.name, "rail": json.loads(await cdp.js(RAIL_JS)), "drawn": json.loads(await cdp.js(STEP_JS))["drawn"]}
    mark = len(cdp.events)
    t0 = await cdp.js("window.__easiProbe.now()")
    stats0 = json.loads(await cdp.js(ep.STATS_JS) or "null")
    await cdp.js(ep.INJECT_WATCH_JS)
    doc = await cdp.call("DOM.getDocument", depth=0)
    node = await cdp.call("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector="#sfari-load_session")
    await cdp.call("DOM.setFileInputFiles", files=[str(path.resolve())], nodeId=node["nodeId"])
    dialogs: list = []
    pictured = False
    last, same, began = None, 0, time.monotonic()
    while time.monotonic() - began < 240:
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
            await cdp.js(CLOSE_JS)
            same = 0
            continue
        text = await cdp.js(SHEET_JS)
        same = same + 1 if text == last and text is not None else 0
        last = text
        if same >= 6 and time.monotonic() - began >= 7.0:
            break
    res["dialogs"] = dialogs
    res["step"] = json.loads(await cdp.js(STEP_JS))
    res["notices"] = [n for n in json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())")) if n["at"] >= t0]
    res["openReads"] = ep._delta(stats0, json.loads(await cdp.js(ep.STATS_JS) or "null"))
    urls = cdp.requests(mark)
    hosts: dict = {}
    for u in urls:
        h = urllib.parse.urlsplit(u).netloc or u.split(":", 1)[0]
        hosts[h] = hosts.get(h, 0) + 1
    res["requestsAfterOpen"] = {"count": len(urls), "byHost": hosts, "example": sorted(u for u in urls if "example.org" in u)}
    res["wouldWarn"] = await cdp.js(GUARD_JS)
    res["rail"] = json.loads(await cdp.js(RAIL_JS)) if res["step"]["worksheet"] else None
    # the worksheet's line for the site's StreamCat reach: empty once the reach is known
    res["lookup"] = await cdp.js("(() => { const e = document.getElementById('sfari-streamcat_lookup_status_ws'); return e ? e.innerText.replace(/\\s+/g, ' ').trim() : ''; })()")
    if over is not None and any(n["text"].startswith("Assessment loaded") for n in res["notices"]):
        # the file was taken after all: whether the report it then gives can be opened
        res["reportOpens"] = await cdp.js(OPEN_REPORT_JS)
        await cdp.js(CLOSE_JS)
    await shot(cdp, out / f"{stem}.opened.png")
    if read and res["step"]["worksheet"]:
        try:
            res["after"] = await read_scenarios(cdp, out, f"{stem}.after", pdf=pdf)
        except RuntimeError as err:
            res["readError"] = str(err)[:600]
        if forms:
            try:
                res["forms"] = json.loads(await cdp.js(FORMS_LINKS_JS) or "null")
            except RuntimeError as err:
                res["forms"] = {"error": str(err)[:300]}
        res["injected"] = json.loads(await cdp.js(ep.INJECT_JS))
        if resave:
            got = await download(cdp, "sfari-save_session")
            if "bytes" in got:
                (out / f"{stem}.resaved.json").write_bytes(got["bytes"])
                res["resaved"] = {"bytes": len(got["bytes"]), "sha256": sha256(got["bytes"]), "sameButTime": _unstamped(got["bytes"]) == _unstamped(path.read_bytes())}
                try:
                    res["resaved"]["facts"] = _file_facts(json.loads(got["bytes"].decode("utf-8")))
                except ValueError as err:
                    res["resaved"]["error"] = str(err)[:200]
            else:
                res["resaved"] = got
    res["errors"] = cdp.errors(mark)
    res["sha256After"] = sha256(path.read_bytes())
    said = "; ".join(d["title"] for d in dialogs) or "no dialog"
    shown = (res.get("after") or {}).get("shown")
    print(f"{stem}: {said}; notices {[(n['text'][:60], n['onTop']) for n in res['notices']]}; "
          f"{((res.get('after') or {}).get('scenarios') or {}).get(shown, {}).get('state', {}).get('progress')}; errors {len(res['errors'])}", flush=True)
    return res


async def edits(cdp: Cdp, url: str, path: Path, out: Path) -> dict:
    """The saved file opened on a new page and edited: copies, a score taken back, New and Delete asked,
    Save, and whether the page would warn before it is left."""
    res: dict = {"opened": await open_file(cdp, url, path, out, "edits", read=False, resave=False)}
    if not res["opened"]["step"]["worksheet"]:
        res["error"] = "the file did not open"
        return res
    res["warnAfterOpen"] = res["opened"].get("wouldWarn")
    state = json.loads(await cdp.js(STATE_JS))
    await cdp.js(f"{SWITCH_JS}({json.dumps('existing')})")
    base = json.loads(await cdp.js(STATE_JS))
    res["base"] = base
    # a scenario started from Existing Conditions, as the dialog offers it
    res["copyAdded"] = json.loads(await cdp.js(f"{ADD_JS}({json.dumps('Copy test')}, null)"))
    res["copy"] = json.loads(await cdp.js(STATE_JS))
    scored = [f for f in base["functions"] if not f["unset"]]
    blank = [f for f in base["functions"] if f["unset"]]
    a, b = scored[2]["i"], scored[4]["i"]
    res["copyEdits"] = {"score": json.loads(await cdp.js(f"{SCORE_JS}({a}, 14, 3)") or "null"),
                        "rating": json.loads(await cdp.js(f"{RATE_JS}({a}, 0, {json.dumps('Neutral')}, {json.dumps('Agree')})") or "null")}
    await cdp.js(f"{SWITCH_JS}({json.dumps('existing')})")
    res["baseAfterCopyEdits"] = json.loads(await cdp.js(STATE_JS))
    res["baseEdit"] = json.loads(await cdp.js(f"{SCORE_JS}({b}, 1, 2)") or "null")
    sid = _sid(json.loads(await cdp.js(STATE_JS)), "Copy test")
    await cdp.js(f"{SWITCH_JS}({json.dumps(sid)})")
    res["copyAfterBaseEdit"] = json.loads(await cdp.js(f"{CARD_JS}({b})") or "null")
    # the original put back as it was
    await cdp.js(f"{SWITCH_JS}({json.dumps('existing')})")
    await cdp.js(f"{SCORE_JS}({b}, {int(base['functions'][b]['score'])}, null)")
    # a blank one
    res["blankAdded"] = json.loads(await cdp.js(f"{ADD_JS}({json.dumps('Blank test')}, {json.dumps('blank')})"))
    res["blank"] = json.loads(await cdp.js(STATE_JS))
    res["deleteAsk"] = json.loads(await cdp.js(DELETE_ASK_JS))
    res["afterDeleteCancel"] = [s["name"] for s in json.loads(await cdp.js(STATE_JS))["scenarios"]]
    # two scenarios added and nothing saved: the page would ask before it is left
    await asyncio.sleep(0.5)
    res["warnAfterEdits"] = await cdp.js(GUARD_JS)
    # a score given to a blank function of Existing Conditions, and taken back
    await cdp.js(f"{SWITCH_JS}({json.dumps('existing')})")
    if blank:
        t = blank[0]["i"]
        clear: dict = {"function": blank[0]["nav"], "fid": blank[0]["fid"], "before": json.loads(await cdp.js(f"{CARD_JS}({t})"))}
        clear["scoredAs"] = json.loads(await cdp.js(f"{SCORE_JS}({t}, 11, null)") or "null")
        clear["scored"] = json.loads(await cdp.js(f"{CARD_JS}({t})"))
        clear["pressed"] = json.loads(await cdp.js(f"{CLEAR_JS}({t})") or "null")
        clear["after"] = json.loads(await cdp.js(f"{CARD_JS}({t})"))
        await shot(cdp, out / "edits.cleared.png")
        got = await download(cdp, "sfari-save_session")
        if "bytes" in got:
            (out / "edits.after-clear.json").write_bytes(got["bytes"])
            doc = json.loads(got["bytes"].decode("utf-8"))
            was = (_state(json.loads(path.read_text(encoding="utf-8")), EXISTING).get("function_scores") or {}).get(blank[0]["fid"], "no record")
            now = (_state(doc, EXISTING).get("function_scores") or {}).get(blank[0]["fid"], "no record")
            clear["fileRecord"] = {"opened": was, "afterClear": now}
        res["clear"] = clear
        # the slider itself, with the mouse, on another function that has no score (where a score cannot
        # be taken back, the one above is scored for good): a press where it rests, and a drag away and
        # back that ends where it began, for which the browser reports no change
        sb = blank[1] if len(blank) > 1 else blank[0]
        t = sb["i"]
        card0 = json.loads(await cdp.js(f"{CARD_JS}({t})"))
        # (where the slider is, read just before each press: reading the card can move the page)
        at = json.loads(await cdp.js(f"{SLIDER_AT_JS}({t})") or "null")
        if at and at["unset"]:
            def place(a: dict, v: int) -> float:
                return a["x"] + 8 + (a["w"] - 16) * v / 15.0          # the middle of a 16 px thumb at v of 0..15

            slide: dict = {"function": sb["nav"], "rests": at["value"], "before": card0, "pressedAt": [round(place(at, at["value"])), round(at["y"])]}
            await mouse(cdp, [place(at, at["value"])], at["y"])
            slide["pressed"] = json.loads(await cdp.js(SHOWN_JS))
            await cdp.js(f"{CLEAR_JS}({t})")
            at = json.loads(await cdp.js(f"{SLIDER_AT_JS}({t})") or "null") or at
            slide["unsetBeforeDrag"] = at.get("unset")
            v = at["value"]
            await mouse(cdp, [place(at, x) for x in (v, v + 1, v + 2, v + 4, v + 2, v + 1, v)], at["y"])
            slide["awayAndBack"] = json.loads(await cdp.js(SHOWN_JS))
            # and once its page is drawn again from what the worksheet holds
            slide["drawnAgain"] = json.loads(await cdp.js(f"{CARD_JS}({t})"))
            await shot(cdp, out / "edits.slider-away-and-back.png")
            got = await download(cdp, "sfari-save_session")
            if "bytes" in got:
                slide["fileRecord"] = (_state(json.loads(got["bytes"].decode("utf-8")), EXISTING).get("function_scores") or {}).get(sb["fid"], "no record")
            await cdp.js(f"{CLEAR_JS}({t})")
            slide["after"] = json.loads(await cdp.js(f"{CARD_JS}({t})"))
            res["slider"] = slide
    # the same on a function that has a note: the note stays
    noted = next((f for f in scored if f.get("note")), None)
    if noted:
        t = noted["i"]
        keep: dict = {"function": noted["nav"], "fid": noted["fid"], "before": json.loads(await cdp.js(f"{CARD_JS}({t})"))}
        keep["pressed"] = json.loads(await cdp.js(f"{CLEAR_JS}({t})") or "null")
        keep["after"] = json.loads(await cdp.js(f"{CARD_JS}({t})"))
        await cdp.js(f"{SCORE_JS}({t}, {int(noted['score'])}, null)")
        keep["restored"] = json.loads(await cdp.js(f"{CARD_JS}({t})"))
        res["clearKeepsNote"] = keep
    # New asks first
    res["newAsk"] = json.loads(await cdp.js(NEW_ASK_JS))
    res["afterNewCancel"] = json.loads(await cdp.js(STEP_JS))
    res["afterNewCancelScenarios"] = [s["name"] for s in json.loads(await cdp.js(STATE_JS))["scenarios"]]
    # Save: the page as it was, and no warning left
    before = json.loads(await cdp.js(STATE_JS))
    one = await download(cdp, "sfari-save_session")
    await asyncio.sleep(0.6)
    res["warnAfterSave"] = await cdp.js(GUARD_JS)
    after = json.loads(await cdp.js(STATE_JS))
    two = await download(cdp, "sfari-save_session")
    res["save"] = {"made": "bytes" in one and "bytes" in two, "pageSame": before == after,
                   "sameButTime": "bytes" in one and "bytes" in two and _unstamped(one["bytes"]) == _unstamped(two["bytes"])}
    if "bytes" in one:
        (out / "edits.saved.json").write_bytes(one["bytes"])
        res["save"]["facts"] = _file_facts(json.loads(one["bytes"].decode("utf-8")))
    res["editAfterSave"] = json.loads(await cdp.js(f"{SCORE_JS}({a}, 6, 7)") or "null")
    await asyncio.sleep(0.5)
    res["warnAfterNextEdit"] = await cdp.js(GUARD_JS)
    # a file chosen while the page holds unsaved work: whether anything is asked first, and what becomes
    # of the work. A question is answered with its own Cancel; then the file is chosen once more, and the
    # question answered with "Open the file".
    held = [s["name"] for s in json.loads(await cdp.js(STATE_JS))["scenarios"]]
    t0 = await cdp.js("window.__easiProbe.now()")
    doc = await cdp.call("DOM.getDocument", depth=0)
    node = await cdp.call("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector="#sfari-load_session")
    await cdp.call("DOM.setFileInputFiles", files=[str(path.resolve())], nodeId=node["nodeId"])
    asked, loaded, began = None, False, time.monotonic()
    while time.monotonic() - began < 25:
        await asyncio.sleep(0.5)
        d = await cdp.js(ep.DIALOG_JS)
        if d:
            asked = json.loads(d)
            await shot(cdp, out / "edits.open-over-unsaved.png")
            await asyncio.sleep(0.8)                # (a dialog takes no Cancel while it is still fading in)
            await cdp.js(CLOSE_JS)
            break
        said = json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())"))
        if any(n["at"] >= t0 and n["text"].startswith("Assessment loaded") for n in said):
            loaded = True
            break
    await asyncio.sleep(2.0)
    now = [s["name"] for s in json.loads(await cdp.js(STATE_JS))["scenarios"]]
    res["openOverUnsaved"] = {"scenariosBefore": held, "scenariosAfter": now, "asked": asked, "fileOpened": loaded, "workKept": now == held,
                              "wouldWarnAfter": await cdp.js(GUARD_JS)}
    if asked and asked.get("title") == "Open this file?":
        t1 = await cdp.js("window.__easiProbe.now()")
        doc = await cdp.call("DOM.getDocument", depth=0)
        node = await cdp.call("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector="#sfari-load_session")
        await cdp.call("DOM.setFileInputFiles", files=[str(path.resolve())], nodeId=node["nodeId"])
        again, opened, began = None, False, time.monotonic()
        while time.monotonic() - began < 40:
            await asyncio.sleep(0.5)
            d = json.loads(await cdp.js(ep.DIALOG_JS) or "null")
            if d and d.get("title") == "Open this file?" and again is None:
                again = d
                await cdp.js("document.getElementById('sfari-confirm_open').click()")
                continue
            said = json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())"))
            if any(n["at"] >= t1 and n["text"].startswith("Assessment loaded") for n in said):
                opened = True
                break
        await asyncio.sleep(2.0)
        await shot(cdp, out / "edits.open-over-unsaved.opened.png")
        res["openOverUnsaved"]["opened"] = {"askedAgain": bool(again), "loaded": opened, "wouldWarn": await cdp.js(GUARD_JS),
                                            "scenariosAfter": [s["name"] for s in json.loads(await cdp.js(STATE_JS))["scenarios"]]}
    res["errors"] = cdp.errors()
    res["scenariosAtStart"] = [s["name"] for s in state["scenarios"]]
    print(f"edits: copy {res['copyAdded'].get('shown')!r}, blank {res['blankAdded'].get('shown')!r}; clear {((res.get('clear') or {}).get('pressed'))}; "
          f"warns: opened {res['warnAfterOpen']}, edited {res['warnAfterEdits']}, saved {res['warnAfterSave']}, edited again {res['warnAfterNextEdit']}", flush=True)
    return res


WORKER_JS = """(async () => {
  if (!('serviceWorker' in navigator)) return 'no workers here';
  const r = await navigator.serviceWorker.getRegistration('download/');
  return r ? (r.active ? 'active' : 'registered') : 'none';
})()"""


async def worker_save(cdp: Cdp, url: str, path: Path, out: Path, downloads: Path) -> dict:
    """Save as the published app saves it: the page loaded with no capture, so the header's Save follows
    its link into a tab of its own, the download worker answers that tab, and the browser writes the file
    into its downloads folder. Whether the page would ask before it is left: after an edit, and once the
    file is there."""
    res: dict = {}
    await cdp.call("Page.navigate", url=f"{url}/?tool={TOOL}")
    end = time.monotonic() + 120
    while time.monotonic() < end:
        await asyncio.sleep(0.5)
        try:
            if await cdp.js(IDLE_JS):
                break
        except RuntimeError:
            pass
    else:
        raise RuntimeError("the page did not come to rest")
    await asyncio.sleep(3.0)
    await cdp.js(ep.WATCH_JS)
    for _ in range(60):
        res["worker"] = await cdp.js(WORKER_JS)
        if res["worker"] == "active":
            break
        await asyncio.sleep(0.5)
    doc = await cdp.call("DOM.getDocument", depth=0)
    node = await cdp.call("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector="#sfari-load_session")
    await cdp.call("DOM.setFileInputFiles", files=[str(path.resolve())], nodeId=node["nodeId"])
    await settle(cdp, least=6.0, most=240.0)
    await cdp.js(CLOSE_JS)
    res["warnAfterOpen"] = await cdp.js(GUARD_JS)
    state = json.loads(await cdp.js(STATE_JS))
    scored = [f for f in state["functions"] if not f["unset"]]
    i, was = scored[0]["i"], int(scored[0]["score"])
    to = 13 if was != 13 else 12
    res["edit"] = json.loads(await cdp.js(f"{SCORE_JS}({i}, {to}, null)") or "null")
    res["fid"] = scored[0]["fid"]
    res["shown"] = state.get("scenario")
    await asyncio.sleep(0.6)
    res["warnAfterEdit"] = await cdp.js(GUARD_JS)
    before = set(p.name for p in downloads.glob("*")) if downloads.exists() else set()
    # the link is pressed as a person presses it (a tab of its own opens only for that)
    await cdp.call("Runtime.evaluate", expression="document.getElementById('sfari-save_session').click()", userGesture=True)
    got, began = None, time.monotonic()
    while time.monotonic() - began < 60:
        await asyncio.sleep(0.5)
        new = [p for p in downloads.glob("*.json") if p.name not in before] if downloads.exists() else []
        if new:
            got = new[0]
            break
    res["seconds"] = round(time.monotonic() - began, 1)
    await asyncio.sleep(1.0)
    res["warnAfterSave"] = await cdp.js(GUARD_JS)
    res["captureOn"] = await cdp.js("typeof window.stafDownloads === 'function'")
    if got is not None:
        data = got.read_bytes()
        shutil.copyfile(got, out / "worker-save.json")
        res["file"] = {"name": got.name, "bytes": len(data), "sha256": sha256(data)}
        try:
            doc2 = json.loads(data.decode("utf-8"))
            sid = next((s["id"] for s in state["scenarios"] if s["name"] == state.get("scenario")), None)
            item = next((it for it in doc2["scenarios"]["items"] if it.get("id") == sid), None) or {}
            res["file"]["score"] = ((item.get("state") or {}).get("function_scores") or {}).get(scored[0]["fid"], {}).get("score")
            res["file"]["wanted"] = to
        except (ValueError, KeyError) as err:
            res["file"]["error"] = str(err)[:200]
    res["editAfterSave"] = json.loads(await cdp.js(f"{SCORE_JS}({i}, {was}, null)") or "null")
    await asyncio.sleep(0.6)
    res["warnAfterNextEdit"] = await cdp.js(GUARD_JS)
    res["errors"] = cdp.errors()
    print(f"worker save: worker {res.get('worker')!r}; file {res.get('file')}; warns: opened {res['warnAfterOpen']}, edited {res['warnAfterEdit']}, "
          f"saved {res['warnAfterSave']}, edited again {res['warnAfterNextEdit']}", flush=True)
    return res


# the files that are chosen over an open assessment: each is to be refused with the page as it was
REFUSED = ("site-latitude-text", "site-longitude-gone", "site-drainage-text", "entries-no-site", "not-an-assessment", "easi-file")
FN_KEYS = ("fid", "head", "score", "band", "unset", "slider", "dot", "count", "footRated", "footScore", "note", "suggest")
METRIC_KEYS = ("mid", "rating", "note", "photos", "photoSrc", "tag", "evidence", "suggested")


def _same_view(a: dict, b: dict, files: bool | str = True) -> list:
    """What differs between a scenario read before Save and after Open (nothing when the same).
    ``files``: the report's CSV and GeoJSON held byte for byte, not at all (False), or the CSV alone ("csv")."""
    diffs = []
    for key in ("index", "bars", "chips", "progress", "reportPrimary"):
        if a["state"].get(key) != b["state"].get(key):
            diffs.append(f"{key}: {a['state'].get(key)!r} then {b['state'].get(key)!r}")
    fa, fb = a["state"]["functions"], b["state"]["functions"]
    if len(fa) != len(fb):
        diffs.append(f"functions: {len(fa)} then {len(fb)}")
    for x, y in zip(fa, fb):
        for key in FN_KEYS:
            if x.get(key) != y.get(key):
                diffs.append(f"{x.get('nav')}: {key} {x.get(key)!r} then {y.get(key)!r}")
        if len(x["metrics"]) != len(y["metrics"]):
            diffs.append(f"{x.get('nav')}: metrics {len(x['metrics'])} then {len(y['metrics'])}")
        for m, n in zip(x["metrics"], y["metrics"]):
            for key in METRIC_KEYS:
                if m.get(key) != n.get(key):
                    diffs.append(f"{m.get('mid')}: {key} {m.get(key)!r} then {n.get(key)!r}")
    if files:
        for key, name in (("csvSha256", "CSV"), ("geojsonSha256", "GeoJSON"))[:1 if files == "csv" else 2]:
            if a.get(key) != b.get(key):
                diffs.append(f"the report's {name} differs")
    return diffs


def _entries(state: dict) -> dict:
    """A scenario's entries as the worksheet shows them: each function's score and note, each metric's
    rating and note, and how many photos."""
    return {"functions": [(f["fid"], None if f["unset"] else f["score"], f["note"]) for f in state["functions"]],
            "metrics": [(m["mid"], m["rating"], m["note"]) for f in state["functions"] for m in f["metrics"]],
            "photos": sum(m["photos"] for f in state["functions"] for m in f["metrics"])}


def _pages(rec: dict) -> tuple:
    """Whether every function's page showed its own function in every scenario read, and what did not."""
    bad = []
    scen = ((rec.get("after") or {}).get("scenarios") or {})
    for name, s in scen.items():
        for f in s["state"]["functions"]:
            if f.get("head") != f.get("nav"):
                bad.append(f"{name}: the page of {f.get('nav')!r} shows {f.get('head')!r}")
    if rec.get("readError"):
        bad.append("reading stopped: " + rec["readError"][:160])
    return (bool(scen) and not bad and not rec.get("errors")), bad


def checks(res: dict) -> list:
    out: list = []

    def add(cid: str, stage: str, what: str, ok, detail: str = "") -> None:
        out.append({"id": cid, "stage": stage, "what": what, "passed": None if ok is None else bool(ok), "detail": detail})

    def dialog(rec: dict, title: str = "Opened with changes") -> dict | None:
        return next((d for d in rec.get("dialogs", []) if d.get("title") == title), None)

    def said(rec: dict, *words: str) -> tuple:
        """Whether the page said it where it is seen: in a dialog on top holding every one of the words."""
        d = dialog(rec)
        if not d:
            return False, ("no dialog; " + ("; ".join(n["text"][:120] for n in rec.get("notices", [])) or "nothing said"))
        text = " ".join(d.get("lines") or [d.get("text", "")])
        missing = [w for w in words if w.lower() not in text.lower()]
        return (d.get("onTop") and not missing), (("not on top; " if not d.get("onTop") else "") + (f"lacks {missing}; " if missing else "") + text[:330])

    def scen(rec: dict, name: str) -> dict:
        return (((rec.get("after") or {}).get("scenarios") or {}).get(name) or {}).get("state") or {}

    made, opens, ed = res.get("made") or {}, res.get("opens") or {}, res.get("edits") or {}
    before = made.get("before") or {}
    saved = opens.get("as-saved") or {}

    # ---- S10: whose a scenario's entries and photos are, and an edit taken back
    if ed and not ed.get("error"):
        base, cp = ed["base"], ed["copy"]
        eb, ec = _entries(base), _entries(cp)
        add("S10-01", "S10", "A scenario started from Existing Conditions has its scores, ratings and notes",
            eb["functions"] == ec["functions"] and eb["metrics"] == ec["metrics"] and cp.get("index") == base.get("index"),
            f"index {base.get('index')} and {cp.get('index')}; {sum(1 for f in ec['functions'] if f[1] is not None)} scores, "
            f"{sum(1 for m in ec['metrics'] if m[1])} ratings, {sum(1 for x in ec['functions'] + ec['metrics'] if x[2])} notes in the copy")
        hint = (ed.get("copyAdded") or {}).get("hint", "")
        add("S10-02", "S10", "It has none of the photos, and the dialog says so before it is added",
            eb["photos"] > 0 and ec["photos"] == 0 and "photos stay with the original" in hint,
            f"photos: {eb['photos']} in Existing Conditions, {ec['photos']} in the copy; the dialog: {hint!r}")
        diffs = _same_view({"state": base}, {"state": ed["baseAfterCopyEdits"]}, files=False)
        add("S10-03", "S10", "An edit in the copy leaves the original as it was, photos included",
            not diffs and bool(ed["copyEdits"].get("score")) and bool(ed["copyEdits"].get("rating")),
            "; ".join(diffs[:4]) or f"the copy's score changed {ed['copyEdits'].get('score')} and its rating {ed['copyEdits'].get('rating')}; Existing Conditions reads as before")
        be, card = ed.get("baseEdit") or {}, ((ed.get("copyAfterBaseEdit") or {}).get("card") or {})
        was = next((f["score"] for f in cp["functions"] if f["i"] == be.get("i")), None)
        add("S10-04", "S10", "An edit of the original afterwards does not reach the copy", bool(be) and card.get("score") == was,
            f"Existing Conditions' score changed from {be.get('from')} to {be.get('to')}; the copy still reads {card.get('score')!r} (it read {was!r})")
        bl = _entries(ed["blank"])
        add("S10-05", "S10", "A blank scenario starts with nothing entered",
            all(f[1] is None and not f[2] for f in bl["functions"]) and all(not m[1] and not m[2] for m in bl["metrics"]) and bl["photos"] == 0
            and str(ed["blank"].get("progress") or "").startswith("0 /"),
            f"{ed['blank'].get('progress')!r}, index {ed['blank'].get('index')!r}, {bl['photos']} photos")
        cl = ed.get("clear") or {}
        if cl:
            pressed, after, first = cl.get("pressed") or {}, (cl.get("after") or {}).get("card") or {}, (cl.get("before") or {}).get("card") or {}
            scored = (cl.get("scored") or {}).get("card") or {}
            back = pressed.get("control") and pressed.get("shown") and after.get("unset") is True and after.get("score") == first.get("score") \
                and after.get("band") == first.get("band") and after.get("footScore") == first.get("footScore")
            add("S10-06", "S10", "A score can be taken back: the function reads as not scored again",
                bool(back) and scored.get("unset") is False and not (first.get("clear") or {}).get("shown"),
                f"{cl.get('function')}: {first.get('score')!r}, {first.get('band')!r}; scored {scored.get('score')!r}, {scored.get('band')!r}; "
                + (f"after the control ({pressed.get('text')!r}): {after.get('score')!r}, {after.get('band')!r}, {after.get('footScore')!r}"
                   if pressed.get("control") else "the page has no control that takes a score back: the function stays scored"))
            r0, r1 = (cl.get("before") or {}).get("rail") or {}, (cl.get("after") or {}).get("rail") or {}
            rec = cl.get("fileRecord") or {}
            keep = ed.get("clearKeepsNote") or {}
            kept = ((keep.get("after") or {}).get("note") == (keep.get("before") or {}).get("note")) and bool((keep.get("before") or {}).get("note")) \
                and ((keep.get("after") or {}).get("card") or {}).get("unset") is True
            add("S10-07", "S10", "After that the index, the count, the list and the saved file are as before the score was given, and a note it has stays",
                bool(back) and r0 == r1 and after.get("dot") == first.get("dot") and rec.get("afterClear") == rec.get("opened") and kept,
                f"rail {r0.get('index')!r}, {r0.get('progress')!r} then {r1.get('index')!r}, {r1.get('progress')!r}; the file's record: {rec.get('opened')!r} then "
                f"{rec.get('afterClear')!r}; a function with a note, cleared: note {'kept' if kept else 'not kept or not cleared'}")
        na = ed.get("newAsk") or {}
        add("S10-08", "S10", "New asks before it clears anything, and Cancel keeps the work",
            na.get("asked") and "Cancel" in (na.get("buttons") or []) and ed["afterNewCancel"]["worksheet"] and "Copy test" in ed.get("afterNewCancelScenarios", []),
            f"{na.get('title')!r}: {str(na.get('text'))[:150]!r}; buttons {na.get('buttons')}; after Cancel the worksheet shows: {ed['afterNewCancel']['worksheet']}")
        da = ed.get("deleteAsk") or {}
        add("S10-09", "S10", "Deleting a scenario asks first, and Cancel keeps it",
            da.get("asked") and "Cancel" in (da.get("buttons") or []) and "Blank test" in ed.get("afterDeleteCancel", []),
            f"{str(da.get('text'))[:150]!r}; buttons {da.get('buttons')}; after Cancel: {ed.get('afterDeleteCancel')}")
        sd = ed.get("slider") or {}
        if sd:
            def scored(rec: dict):
                text = str((rec.get("rail") or {}).get("progress") or "")
                return int(text.split(" /")[0]) if text.split(" /")[0].isdigit() else None

            b4, pr, ab = sd.get("before") or {}, sd.get("pressed") or {}, sd.get("awayAndBack") or {}
            rests = str(sd.get("rests"))
            cp, ca = pr.get("card") or {}, ab.get("card") or {}
            add("S10-10", "S10", "A press on the handle of an unscored slider, where it rests, gives that score",
                cp.get("unset") is False and cp.get("score") == rests and scored(b4) is not None and scored(pr) == scored(b4) + 1,
                f"{sd.get('function')}: the slider rests at {rests}; after the press the card reads {cp.get('score')!r}, {cp.get('band')!r}, "
                f"and the rail {(pr.get('rail') or {}).get('progress')!r} (before: {(b4.get('rail') or {}).get('progress')!r})")
            rec = sd.get("fileRecord")
            add("S10-11", "S10", "A score dragged away from where the slider rests and back, in one drag, is the score the card shows and the worksheet holds",
                ca.get("unset") is False and ca.get("score") == rests and scored(b4) is not None and scored(ab) == scored(b4) + 1
                and isinstance(rec, dict) and rec.get("score") == sd.get("rests"),
                f"after the drag the card reads {ca.get('score')!r}, {ca.get('band')!r}, {ca.get('footScore')!r}; the rail "
                f"{(ab.get('rail') or {}).get('progress')!r} (before: {(b4.get('rail') or {}).get('progress')!r}); the saved file's record: {rec!r}; "
                f"its page drawn again reads {((sd.get('drawnAgain') or {}).get('card') or {}).get('score')!r}")
        ov = ed.get("openOverUnsaved")
        if ov:
            a = ov.get("asked") or {}
            add("S10-12", "S10", "A file chosen while the page holds unsaved work is asked about first, and Cancel keeps the work",
                a.get("title") == "Open this file?" and a.get("onTop") and ov.get("workKept") and not ov.get("fileOpened") and ov.get("wouldWarnAfter") is True,
                (f"asked: {' '.join(a.get('lines') or [])[:200]} [{', '.join(a.get('buttons') or [])}]" if a else "nothing was asked")
                + f"; the file opened: {ov.get('fileOpened')}; the scenarios kept: {ov.get('workKept')}; still unsaved: {ov.get('wouldWarnAfter')}")
            op = ov.get("opened")
            add("S10-13", "S10", "Asked again and told to open the file, the page opens it, and nothing is unsaved",
                bool(op) and op.get("askedAgain") and op.get("loaded") and op.get("wouldWarn") is False and op.get("scenariosAfter") == ed.get("scenariosAtStart"),
                f"loaded: {op.get('loaded')}; the scenarios: {op.get('scenariosAfter')}; unsaved: {op.get('wouldWarn')}" if op
                else "there was no question to answer")

    # ---- S11: the saved file travels
    if saved:
        add("S11-01", "S11", "The saved file opens on the Assessment step with its worksheet, on the scenario it was saved on",
            saved["step"]["worksheet"] and (saved.get("after") or {}).get("shown") == before.get("shown"),
            f"{saved['step']['head']!r}; saved on {before.get('shown')!r}, opened on {(saved.get('after') or {}).get('shown')!r}")
        diffs = []
        for name, b4 in (before.get("scenarios") or {}).items():
            after = ((saved.get("after") or {}).get("scenarios") or {}).get(name)
            diffs += [f"{name}: missing after Open"] if after is None else [f"{name}: {d}" for d in _same_view(b4, after)]
        n = len(before.get("scenarios") or {})
        add("S11-02", "S11", "Every scenario reads as before Save: the index, each function's score and note, each metric's rating, note, photos and evidence, "
            "and the report's files", not diffs and n > 0, "; ".join(diffs[:6]) or f"{n} scenarios, the reports' CSV and GeoJSON byte for byte")
        pulls = [x for x in saved.get("notices", []) if "desktop evidence" in (x["text"] or "") or x["id"] == "shiny-notification-pull"]
        reads = saved.get("openReads") or {}
        add("S11-03", "S11", "Open pulls no desktop evidence again", not pulls and saved["step"]["worksheet"],
            f"no pull started; Open read {reads.get('requests')} data files ({reads.get('bytes')} bytes) for the site's map, where picking, delineating "
            f"and pulling read {(made.get('siteReads') or {}).get('requests')}")
        add("S11-04", "S11", "A file the tool saved opens with nothing to say", not saved.get("dialogs") and not saved.get("errors"),
            "; ".join(d["title"] for d in saved.get("dialogs", [])) or "no dialog")
        add("S11-05", "S11", "The opened file's bytes are unchanged", saved.get("sha256") == saved.get("sha256After"), saved.get("sha256", "")[:16])
        add("S11-06", "S11", "Saved again with nothing changed, the file is the same but for its time", (saved.get("resaved") or {}).get("sameButTime") is True,
            f"{(saved.get('resaved') or {}).get('bytes')} bytes")
        facts = ((saved.get("resaved") or {}).get("facts") or {}).get("scenarios") or {}
        shownPhotos = {name: _entries(s["state"])["photos"] for name, s in ((saved.get("after") or {}).get("scenarios") or {}).items()}
        wrote = res.get("savedFacts", {}).get("scenarios") or {}
        add("S11-07", "S11", "Photos travel: each scenario shows its own after Open, and Save writes them again",
            bool(shownPhotos) and all(shownPhotos.get(k) == v.get("photos") for k, v in wrote.items()) and all(facts.get(k, {}).get("photos") == v.get("photos") for k, v in wrote.items())
            and sum(v.get("photos", 0) for v in wrote.values()) >= 2,
            "; ".join(f"{k}: {v.get('photos')} in the file, {shownPhotos.get(k)} shown, {facts.get(k, {}).get('photos')} saved again" for k, v in wrote.items()))
    rw = opens.get("rewritten") or {}
    if rw:
        # (that program wrote each object's keys in another order: the report's CSV is held byte for byte,
        # and its GeoJSON, which carries the site's outlines as the file holds them, by what it says)
        dirs = res.get("dirs") or {}
        diffs, alike = [], 0
        for name, b4 in (before.get("scenarios") or {}).items():
            after = ((rw.get("after") or {}).get("scenarios") or {}).get(name)
            diffs += [f"{name}: missing"] if after is None else [f"{name}: {d}" for d in _same_view(b4, after, files="csv")]
            if after is None or not b4.get("geojsonSha256"):
                continue
            one = Path(dirs.get("made", "")) / f"as-saved.before.{b4.get('id')}.report.geojson"
            two = Path(dirs.get("out", "")) / f"rewritten.after.{after.get('id')}.report.geojson"
            try:
                same = json.loads(one.read_text(encoding="utf-8")) == json.loads(two.read_text(encoding="utf-8"))
            except (OSError, ValueError) as err:
                same = False
                diffs.append(f"{name}: the report's GeoJSON could not be read ({str(err)[:80]})")
            if same:
                alike += 1
            else:
                diffs.append(f"{name}: the report's GeoJSON says something else")
        add("S11-08", "S11", "The same work written out by another program opens with nothing said, and reads the same",
            not rw.get("dialogs") and not diffs and rw["step"]["worksheet"],
            "; ".join(diffs[:5]) or f"no dialog, every scenario as before Save, the reports' CSV byte for byte and {alike} GeoJSON saying the same")
    lg = opens.get("legacy-v1") or {}
    if lg:
        ok, how = said(lg, "Not Applicable")
        diffs = []
        for name, b4 in (before.get("scenarios") or {}).items():
            after = ((lg.get("after") or {}).get("scenarios") or {}).get(name)
            diffs += [f"{name}: missing"] if after is None else [f"{name}: {d}" for d in _same_view(b4, after, files=False)]
        add("S11-09", "S11", "A file from before the shared format opens with the same entries, and what it marks Not Applicable is said",
            ok and not diffs and lg["step"]["worksheet"], ("; ".join(diffs[:4]) + "; " if diffs else "every scenario as before Save; ") + how)

    def left_out(cid: str, names: list, what: str, *words: str, also=None) -> None:
        got = [(n, opens.get(n)) for n in names if opens.get(n)]
        if not got:
            return
        oks, hows = [], []
        for n, rec in got:
            ok, how = said(rec, *words)
            pg, bad = _pages(rec)
            extra = also(rec) if also else (True, "")
            oks.append(bool(ok) and pg and bool(extra[0]))
            hows.append(f"[{n}] " + ("; ".join(bad[:2]) + "; " if bad else "") + (f"errors: {rec.get('errors')[:1]}; " if rec.get("errors") else "")
                        + (extra[1] + "; " if extra[1] else "") + how[:260])
        add(cid, "S11", what, all(oks), " | ".join(hows)[:900])

    def unrated(name: str):
        def check(rec: dict) -> tuple:
            mid = (res.get("variantMetric") or {}).get(name)
            for f in scen(rec, EXISTING).get("functions", []):
                for m in f["metrics"]:
                    if m["mid"] == mid:
                        return m["rating"] == "", f"{mid} reads {m['rating']!r}, the page counts {f.get('count')!r}"
            return False, f"{mid} not found"
        return check

    left_out("S11-10", ["rating-not-a-rating"], "A rating that is no rating is left unrated, and the page says so", "rating", also=unrated("rating-not-a-rating"))
    left_out("S11-11", ["rating-other-case"], "A rating written in another case is left unrated, and the page says so", "rating", also=unrated("rating-other-case"))
    left_out("S11-12", ["metric-note-number", "metric-note-object", "function-note-list"],
             "A note that is no text is left out, the page says so, and every function's page still shows", "note")
    left_out("S11-13", ["photos-not-a-list", "metric-record-word"], "Photos that are no list and a record that is no record are left out, and the page says so", "could not read")
    left_out("S11-14", ["unknown-metric"], "An entry for a metric SFARI does not have is left out, and the page says so", "does not have")
    uf = opens.get("unknown-function-scored") or {}
    if uf:
        ok, how = said(uf, "does not have")
        want = (before.get("scenarios") or {}).get(EXISTING, {}).get("state", {}).get("progress")
        got = scen(uf, EXISTING).get("progress")
        add("S11-15", "S11", "A function SFARI does not have is not counted, and the page says it was left out", ok and got == want and bool(want),
            f"the count reads {got!r} (the file as saved: {want!r}); " + how[:300])
    bp = opens.get("blank-plan-padded") or {}
    if bp:
        ok, how = said(bp, "does not have")
        st = scen(bp, BLANK)
        want = (before.get("scenarios") or {}).get(BLANK, {}).get("state", {})
        add("S11-16", "S11", "A partly scored scenario does not read as complete: entries for functions SFARI does not have are not counted",
            ok and st.get("progress") == want.get("progress") and st.get("reportPrimary") is False and bool(want),
            f"{BLANK}: the count reads {st.get('progress')!r} (as saved: {want.get('progress')!r}), the report button marked as complete: {st.get('reportPrimary')}; " + how[:260])
    sw = opens.get("score-not-whole") or {}
    if sw:
        ok, how = said(sw, "whole numbers")
        add("S11-17", "S11", "A score that is no whole number from 0 to 15 is left blank, and the page says so", ok and _pages(sw)[0], how[:300])
    left_out("S11-18", ["evidence-not-a-record"], "Desktop evidence that is no record is left out, and the page says so", "evidence")
    em = opens.get("evidence-as-markup") or {}
    if em:
        inj = em.get("injected") or {}
        ok, how = said(em, "evidence")
        note = next((m["note"] for f in scen(em, EXISTING).get("functions", []) for m in f["metrics"] if (m.get("note") or "").startswith("<img")), None)
        add("S11-19", "S11", "Evidence written as markup: nothing of it becomes part of the page, the page says so, and markup written as a note stays text",
            ok and inj.get("marked") == 0 and inj.get("flag") == 0 and bool(note) and _pages(em)[0],
            f"elements a file could bring: {inj.get('marked')}, handlers run: {inj.get('flag')}; the note reads {note!r}; " + how[:240])
    sn = opens.get("suggestion-not-a-rating") or {}
    if sn:
        mid = (res.get("variantMetric") or {}).get("suggestion-not-a-rating")
        row = next((m for f in scen(sn, EXISTING).get("functions", []) for m in f["metrics"] if m["mid"] == mid), {})
        ok, how = said(sn, "suggest")
        add("S11-20", "S11", "A suggested rating that is no rating is not offered, and the page says so", ok and not row.get("suggested") and not row.get("use") and _pages(sn)[0],
            f"{mid}: suggested {row.get('suggested')!r}, Use offers {row.get('use')!r}; " + how[:260])
    se = opens.get("scenario-entries-word") or {}
    if se:
        ok, how = said(se, COPY)
        add("S11-21", "S11", "A scenario whose entries cannot be read is shown with nothing entered, and the page says so", ok and _pages(se)[0],
            f"{COPY}: {scen(se, COPY).get('progress')!r}; " + how[:300])
    def refused(cid: str, name: str, what: str, *words: str) -> None:
        """A file chosen over an open assessment and not opened: the reason is in a dialog that stays up,
        and the page is as it was."""
        sl = opens.get(name) or {}
        if not sl:
            return
        d = dialog(sl, "File not opened")
        text = " ".join((d or {}).get("lines") or [(d or {}).get("text", "")])
        missing = [w for w in words if w.lower() not in text.lower()]
        under = sl.get("under") or {}
        kept = sl["step"]["worksheet"] and bool(under) and sl.get("rail") == under.get("rail") and sl["step"].get("drawn") == under.get("drawn")
        loaded = any(n["text"].startswith("Assessment loaded") for n in sl.get("notices", []))
        add(cid, "S11", what, bool(d) and d.get("onTop") and not missing and bool(kept) and not loaded,
            f"the assessment on the page before: {(under.get('rail') or {}).get('scenario')!r}, {(under.get('rail') or {}).get('progress')!r}; after: "
            f"worksheet shown {sl['step']['worksheet']}, {(sl.get('rail') or {}).get('progress')!r}; "
            + (f"the file was opened, and its report opens: {sl.get('reportOpens')}; " if "reportOpens" in sl else "")
            + (f"the dialog: {text[:240]}" if d else "no dialog that stays up; " + ("; ".join(n["text"][:200] for n in sl.get("notices", [])) or "nothing said")))

    refused("S11-22", "site-latitude-text", "A file whose report could not be shown is refused before the page changes: the assessment that was on the page "
            "stays, and the reason stays up", "site cannot be read")
    # every file that opened: each function's page shows its own function, the report opens for every
    # scenario with a score, and nothing fails unseen
    stopped, noReport, n = [], [], 0
    for name, rec in opens.items():
        # (a file chosen over an open assessment is one that is refused: the worksheet shown is not its own)
        if not rec.get("step", {}).get("worksheet") or rec.get("under"):
            continue
        n += 1
        pg, bad = _pages(rec)
        if not pg:
            stopped.append(f"{name}: " + ("; ".join(bad[:2]) or "; ".join(rec.get("errors", [])[:1]) or "not read")[:200])
        for sname, s in ((rec.get("after") or {}).get("scenarios") or {}).items():
            if s.get("reportError") or s.get("csvError") or s.get("geojsonError"):
                noReport.append(f"{name}, {sname}: {s.get('reportError') or s.get('csvError') or s.get('geojsonError')}")
    if n:
        add("S11-23", "S11", "In every file that opens, each function's page shows in every scenario, with no failure the page does not show", not stopped,
            "; ".join(stopped[:5]) or f"{n} files opened")
        add("S11-24", "S11", "In every file that opens, the report opens for each scenario that has a score, and its CSV and GeoJSON are made", not noReport,
            "; ".join(noReport[:5]) or f"{n} files opened")
    refused("S11-26", "site-longitude-gone", "A site with half a point is refused before the page changes, and the reason stays up", "site cannot be read")
    refused("S11-27", "site-drainage-text", "A site whose drainage area is no number is refused before the page changes, and the reason stays up", "drainage area")
    refused("S11-28", "entries-no-site", "A file of entries and no site, which could not be shown, is refused, and the reason stays up", "no site")
    enr = opens.get("evidence-not-records") or {}
    if enr:
        ok, how = said(enr, "pulls it again")
        rows = [m for f in scen(enr, EXISTING).get("functions", []) for m in f["metrics"] if m.get("evidence")]
        add("S11-29", "S11", "Desktop evidence that cannot be read at all is pulled again, and the page says so", ok and _pages(enr)[0] and len(rows) > 0,
            f"{len(rows)} metric rows show desktop evidence after Open; " + how[:260])
    rm = opens.get("retired-metrics") or {}
    if rm:
        ok, how = said(rm, "earlier SFARI", "High-flow velocity", "Bank and floodplain soil condition", "rated Agree", "Fast at the bend.", "Open left them out")
        add("S11-30", "S11", "An older file's entries for the two metrics SFARI no longer has are named as what they were, with what they hold, and the page "
            "says Open left them out", ok and _pages(rm)[0], how[:520])
    refused("S11-32", "not-an-assessment", "A file that is no assessment at all is not opened as an empty one: the assessment on the page stays, and the "
            "reason stays up", "not a SFARI assessment")
    refused("S11-33", "easi-file", "A file another tool saved is refused with its reason in the dialog that stays up", "EASI assessment")
    ct = opens.get("reach-comid-text") or {}
    if ct:
        add("S11-31", "S11", "A reach's COMID written as text opens with nothing said, and the worksheet does not wait on the stream for good",
            ct["step"]["worksheet"] and not ct.get("dialogs") and not ct.get("lookup") and _pages(ct)[0],
            f"the worksheet's line for the reach: {ct.get('lookup')!r}; " + ("; ".join(d["title"] for d in ct.get("dialogs", [])) or "no dialog"))
    re = res.get("reopens") or {}
    if re:
        again = {k: [d for d in v.get("dialogs", []) if not any("not shown, because" in line for line in d.get("lines", [])) or len(d.get("lines", [])) > 2]
                 for k, v in re.items()}
        loud = {k: v for k, v in again.items() if v}
        failed = [k for k, v in re.items() if v.get("probeError") or not v.get("step", {}).get("worksheet")]
        add("S11-25", "S11", "What Open put right or left out is said once: the file it then saved opens with nothing more to say", not loud and not failed,
            "; ".join(f"{k}: {' '.join(v[0].get('lines', []))[:150]}" for k, v in loud.items())[:500] or (f"did not open: {failed}" if failed else f"{len(re)} files saved after a dialog, opened again with none"))

    # ---- S12: what Save leaves on the page
    if ed and not ed.get("error"):
        sv = ed.get("save") or {}
        add("S12-01", "S12", "Save makes its file and changes nothing on the page: saved twice, the files are the same but for their time",
            sv.get("made") and sv.get("pageSame") and sv.get("sameButTime"), f"file made: {sv.get('made')}; the page reads the same: {sv.get('pageSame')}; the two files alike: {sv.get('sameButTime')}")
        add("S12-02", "S12", "The page asks before it is left only while there is unsaved work: not after Open, after an edit, not after Save, after the next edit",
            ed.get("warnAfterOpen") is False and ed.get("warnAfterEdits") is True and ed.get("warnAfterSave") is False and ed.get("warnAfterNextEdit") is True,
            f"after Open {ed.get('warnAfterOpen')}, after edits {ed.get('warnAfterEdits')}, after Save {ed.get('warnAfterSave')}, after the next edit {ed.get('warnAfterNextEdit')}")
    wk = res.get("workerSave") or {}
    if wk:
        f = wk.get("file") or {}
        add("S12-03", "S12", "Save as the published app saves it, through the download worker: the file arrives with the work, and only then does the page "
            "stop asking before it is left", wk.get("worker") == "active" and wk.get("captureOn") is False and bool(f) and f.get("score") == f.get("wanted")
            and wk.get("warnAfterOpen") is False and wk.get("warnAfterEdit") is True and wk.get("warnAfterSave") is False and wk.get("warnAfterNextEdit") is True,
            f"the download worker: {wk.get('worker')!r}; the file: {f.get('name')!r}, {f.get('bytes')} bytes, the changed score in it {f.get('score')!r} "
            f"(wanted {f.get('wanted')!r}), after {wk.get('seconds')} s; asks before leaving: after Open {wk.get('warnAfterOpen')}, after the edit "
            f"{wk.get('warnAfterEdit')}, after Save {wk.get('warnAfterSave')}, after the next edit {wk.get('warnAfterNextEdit')}"
            + (f"; {wk.get('error')}" if wk.get("error") else ""))
    off = res.get("offline") or {}
    if off:
        add("OFF-01", "S11", "With the data host out of reach, the saved file still opens with its worksheet and its entries",
            off["step"]["worksheet"] and not [d for d in off.get("dialogs", [])],
            f"worksheet shown: {off['step']['worksheet']}; " + ("; ".join(n["text"][:120] for n in off.get("notices", [])) or "nothing said"))
    return out


def readings(res: dict) -> dict:
    """What is recorded and not held to a result: the keys SFARI does not write, after Open and Save; a
    link to another host; and what Open read."""
    out: dict = {}
    opens = res.get("opens") or {}
    ek = (opens.get("extra-keys") or {})
    if ek:
        facts = (ek.get("resaved") or {}).get("facts") or {}
        out["keysSfariDoesNotWrite"] = {
            "said": [" ".join(d.get("lines", []))[:300] for d in ek.get("dialogs", [])],
            "atTheTopAfterSave": "x_extra" in (facts.get("keys") or []), "inToolDataAfterSave": "x_extra" in (facts.get("toolDataKeys") or []),
            "inEntriesAfterSave": {k: "x_extra" in v.get("stateKeys", []) for k, v in (facts.get("scenarios") or {}).items()},
            "shownAtSave": (ek.get("after") or {}).get("shown")}
    lk = opens.get("link-other-host") or {}
    if lk:
        out["linkToAnotherHost"] = {"getForms": lk.get("forms"), "requestsToIt": (lk.get("requestsAfterOpen") or {}).get("example"),
                                    "said": [" ".join(d.get("lines", []))[:300] for d in lk.get("dialogs", [])]}
    po = opens.get("photo-outside") or {}
    if po:
        out["photoOutsideTheFile"] = {"requestsToIt": (po.get("requestsAfterOpen") or {}).get("example"),
                                      "said": [" ".join(d.get("lines", []))[:300] for d in po.get("dialogs", [])]}
    sv = opens.get("as-saved") or {}
    if sv:
        out["openReads"] = {"reads": sv.get("openReads"), "byHost": (sv.get("requestsAfterOpen") or {}).get("byHost")}
    ov = (res.get("edits") or {}).get("openOverUnsaved")
    if ov:
        out["openOverUnsavedWork"] = ov
    return out


async def run(args) -> int:
    ep.PORT = args.port
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    res: dict = {"url": args.url, "when": time.strftime("%Y-%m-%d %H:%M:%S"), "made": {}, "opens": {},
                 "dirs": {"made": str(Path(args.files).resolve() if args.files else out), "out": str(out)}}
    if args.files:
        src = Path(args.files).resolve()
        earlier = json.loads((src / "probe.json").read_text(encoding="utf-8"))
        res["made"] = earlier.get("made") or {}
        res["madeBy"] = earlier.get("madeBy") or {"url": earlier.get("url"), "when": earlier.get("when"), "build": (earlier.get("made") or {}).get("build")}
        if src == out:
            # a run in parts: what the earlier parts read is kept, and where the saved file was made
            res["dirs"]["made"] = (earlier.get("dirs") or {}).get("made") or str(out)
            res["opens"] = earlier.get("opens") or {}
            for key in ("offline", "browser", "reopens", "edits", "workerSave"):
                if earlier.get(key):
                    res[key] = earlier[key]
        elif (src / "as-saved.json").exists():
            shutil.copyfile(src / "as-saved.json", out / "as-saved.json")
    else:
        async with Browser(out / "downloads") as cdp:
            res["browser"] = cdp.browser
            res["made"] = await make(cdp, args.url, args, out)
    if args.made:
        res["dirs"]["made"] = str(Path(args.made).resolve())
    first = out / "as-saved.json"
    saved = json.loads(first.read_text(encoding="utf-8"))
    res["savedFacts"] = _file_facts(saved)
    order = [f["fid"] for f in ((res["made"].get("before") or {}).get("scenarios") or {}).get(EXISTING, {}).get("state", {}).get("functions", [])]
    v = variants(saved, order)
    res["variants"] = v["what"]
    # the metric each of these files changes, for the checks that read its row
    ex = _state(saved, EXISTING).get("metric_scores") or {}
    rated = [m for m, x in ex.items() if isinstance(x, dict) and x.get("likert") in RATINGS]
    ev = (saved.get("toolData") or {}).get("evidence") or {}
    suggesting = [m for m, e in ev.items() if isinstance(e, dict) and e.get("status") == "ok" and e.get("value_text") and isinstance(e.get("suggested_likert"), str) and e["suggested_likert"]]
    res["variantMetric"] = {"rating-not-a-rating": rated[0], "rating-other-case": rated[1], "suggestion-not-a-rating": suggesting[0] if suggesting else None}
    files: dict = {"as-saved": first}
    for name, body in v["files"].items():
        path = out / f"{name}.json"
        if name == "rewritten":
            path.write_text(json.dumps(body, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8", newline="\n")
        else:
            path.write_text(json.dumps(body, ensure_ascii=False, separators=(",", ":")), encoding="utf-8", newline="\n")
        files[name] = path
    only = set(args.only.split(",")) if args.only else None
    skip = set(args.skip.split(",")) if args.skip else set()

    def wanted(name: str) -> bool:
        return (only is None or name in only) and name not in skip

    def keep() -> None:
        (out / "probe.json").write_text(json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8", newline="\n")

    def failed(path: Path, err: Exception) -> dict:
        return {"file": path.name, "probeError": str(err)[:600], "dialogs": [], "notices": [], "step": {"worksheet": False, "head": "", "drawn": None}}

    # the saved file first, in a browser that has nothing cached
    if wanted("as-saved"):
        async with Browser(out / "downloads") as cdp:
            res.setdefault("browser", cdp.browser)
            res["opens"]["as-saved"] = await open_file(cdp, args.url, first, out, "as-saved", pdf=args.pdf)
            keep()
    if wanted("edits"):
        async with Browser(out / "downloads") as cdp:
            try:
                res["edits"] = await edits(cdp, args.url, first, out)
            except RuntimeError as err:
                res["edits"] = {"error": str(err)[:600]}
                print(f"edits: {err}", flush=True)
            keep()
    async with Browser(out / "downloads") as cdp:
        for name, path in files.items():
            if name == "as-saved" or not wanted(name):
                continue
            try:
                refusal = name in REFUSED
                res["opens"][name] = await open_file(cdp, args.url, path, out, name, forms=name == "link-other-host", over=first if refusal else None,
                                                     read=not refusal, resave=not refusal)
            except RuntimeError as err:
                res["opens"][name] = failed(path, err)
                print(f"{name}: {err}", flush=True)
            keep()
    # each file Save wrote after a dialog, opened once more
    again = [name for name in files if (out / f"{name}.resaved.json").exists() and wanted(name) and (res["opens"].get(name) or {}).get("dialogs")]
    if again and not args.no_reopen:
        async with Browser(out / "downloads") as cdp:
            for name in again:
                try:
                    res.setdefault("reopens", {})[name] = await open_file(cdp, args.url, out / f"{name}.resaved.json", out, f"{name}.reopened", read=False, resave=False)
                except RuntimeError as err:
                    res.setdefault("reopens", {})[name] = failed(out / f"{name}.resaved.json", err)
                    print(f"{name} (saved, opened again): {err}", flush=True)
                keep()
    if wanted("worker-save"):
        # (a folder of its own: the file is found there by being new)
        async with Browser(out / "downloads-worker") as cdp:
            try:
                res["workerSave"] = await worker_save(cdp, args.url, first, out, out / "downloads-worker")
            except RuntimeError as err:
                res["workerSave"] = {"error": str(err)[:600]}
                print(f"worker save: {err}", flush=True)
            keep()
    if args.offline:
        async with Browser(out / "downloads", blocked=["huggingface.co", "*.huggingface.co", "*.hf.co"]) as cdp:
            try:
                res["offline"] = await open_file(cdp, args.url, first, out, "offline", read=False, resave=False)
            except RuntimeError as err:
                res["offline"] = failed(first, err)
    res["checks"] = checks(res)
    res["readings"] = readings(res)
    keep()
    passed = sum(1 for c in res["checks"] if c["passed"])
    for c in res["checks"]:
        print(f"{'pass' if c['passed'] else 'FAIL'}  {c['id']}  {c['what']}  [{c['detail'][:170]}]", flush=True)
    print(f"{passed} of {len(res['checks'])} checks passed; results in {out}", flush=True)
    return 0 if passed == len(res["checks"]) else 1


def _where(text: str) -> tuple:
    lat, lon, zoom = text.split(",")
    return float(lat), float(lon), int(zoom)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--url", default=LIVE, help="the app's address (default: the published one)")
    ap.add_argument("--out", default=str(HERE / "dist" / "sfari-reopen"))
    ap.add_argument("--site", type=_where, default=(43.68913, -72.255669, 16), help="LAT,LON,ZOOM of the site (clicked at that point)")
    ap.add_argument("--files", default="", help="a folder of an earlier run: its saved file and readings, with no new site")
    ap.add_argument("--made", default="", help="the folder the saved file was made in, when a run in parts no longer knows it")
    ap.add_argument("--only", default="", help="open only these (names without .json, comma separated; edits for the editing page)")
    ap.add_argument("--skip", default="", help="leave these out (the same names)")
    ap.add_argument("--pdf", action="store_true", help="also make the report's PDF once")
    ap.add_argument("--offline", action="store_true", help="also open the saved file with the data host out of reach")
    ap.add_argument("--no-reopen", action="store_true", help="do not open the files Save wrote a second time")
    ap.add_argument("--port", type=int, default=9351, help="the browser's debugging port")
    sys.exit(asyncio.run(run(ap.parse_args())))
