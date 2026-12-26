"""Open's question before it replaces unsaved work, in EASI, SFARI and DEEP, driven in a browser.

What a person does, in headless Edge, against the app at ``--url`` (the published one by default), once
for each tool that is given a saved file of its own:

1. Opens the file through the header's Open on a new page. Nothing is unsaved, so nothing is asked.
2. Changes one entry (a rating in EASI, a function's score in SFARI, a measured value in DEEP), so that
   the page holds unsaved work, and chooses the file again. The page asks "Open this file?" and names it.
3. Cancel: the page is as it was, its work still unsaved, and nothing says the file was loaded.
4. Chooses the file once more and says "Open the file", as soon as the question is seen, while it is
   still fading in: the file is on the page, the change is gone, and nothing is unsaved.
5. Changes an entry again and chooses a file the tool refuses (another tool's): nothing is asked, since
   nothing would have been replaced, the refusal is said as before, and the page is as it was.
6. Opens About, and the file is chosen while About is up (the header is out of a person's reach then:
   this stands for a file chosen just before About was pressed, whose checks end once About is open).
   The question waits for About to close, comes up then, and after Cancel nothing is left over the
   page: no dialog, no backdrop, the header within reach, the work as it was.

7. In SFARI: asks for the report from the rail and chooses the file at once. The report is still being
   prepared (its basin map is drawn first), and must not open in the question's place: the question
   comes and stays, Cancel leaves the page as it was, and the report opens when it is asked for again.
   In EASI, with ``--screening``, on a page of its own: picks a stream at ``--where``, delineates it,
   chooses the file, and with the question up starts the screening by a script's click (the pane lies
   under the question's backdrop). That stands for a screening started a moment before the file was
   chosen and still running when the question comes: where a screening is over before a file's checks
   are, the two pressed in turn never give that order. The screening's report, which opens by itself
   when the screening ends, takes the question's place; when the report is closed the question is on
   the page again, to be cancelled. This needs the data host, and takes a few minutes.

8. Chooses the file once more and, with the question up, opens About from the header, as the keyboard
   can until the question holds the focus (the mouse cannot: the header lies under the question's
   backdrop). About takes the question's place; when About is closed the question is on the page again,
   and Cancel leaves the page as it was with nothing over it.

Seven checks a tool, numbered as the steps (01 to 06, and 08), one more in SFARI (07, the report) and
one more in EASI with ``--screening`` (07, the screening): 23 with all three tools. A build that asks
nothing fails the second to the fourth and from the sixth on: the file takes the place of the work at
once. Writes ``probe.json`` and screenshots into ``--out`` (default ``dist/open-asks``, ignored by git).

    .venv\\Scripts\\python apps/staf-web/parity/open_asks_probe.py --easi FILE --sfari FILE --deep FILE
        [--screening] [--where LAT,LON,ZOOM] [--url URL] [--out DIR] [--port N]

The files are assessments the tools saved, for instance the ones the three reopen probes write
(``as-saved.json`` of ``easi_reopen_probe.py`` and of ``sfari_reopen_probe.py``, ``complete.json`` of
``deep_reopen_probe.py``). The file a tool refuses is another tool's: SFARI's for EASI and DEEP, EASI's
for SFARI, so each run needs the files of two tools at least.
"""
from __future__ import annotations

import argparse
import asyncio
import json
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import deep_reopen_probe as dp  # noqa: E402
import easi_reopen_probe as ep  # noqa: E402
import sfari_reopen_probe as sp  # noqa: E402
from capture import ASSESS_JS, BASIN_JS, CLICK_JS, CLOSE_JS, IDLE_JS, PICK_JS, STREAMS_JS, VIEW_JS  # noqa: E402
from easi_reopen_probe import Browser, Cdp, shot  # noqa: E402

HERE = Path(__file__).resolve().parents[1]
LIVE = "https://usace-wrises.github.io/staf/app"
NAMES = {"easi": "EASI", "sfari": "SFARI", "deep": "DEEP"}
QUESTION = "Open this file?"

# what the tool's page shows, as a person reads it: the step, the worksheet's text, and what its boxes hold
SNAP_JS = """((tool) => {
  const sec = document.querySelector('.staf-section[data-staf-tool="' + tool + '"]');
  const ws = document.getElementById(tool + '-worksheet');
  const flat = (e) => (e ? e.innerText.replace(/\\s+/g, ' ').trim() : '');
  const head = sec ? sec.querySelector('.easi-leftpane .easi-pane-head') : null;
  const boxes = ws ? [...ws.querySelectorAll('select, input:not([type="file"]), textarea')].map((e) => (e.type === 'checkbox' ? String(e.checked) : e.value)) : [];
  return JSON.stringify({ worksheet: !!(ws && ws.innerText.trim()), head: flat(head), text: flat(ws), boxes });
})"""


# what lies over the page: an open dialog, a backdrop, and whether the header's About is what a click on it would reach
OVER_JS = """((tool) => {
  const a = document.getElementById(tool + '-nav_about');
  const r = a ? a.getBoundingClientRect() : null;
  const top = r && r.width ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
  return JSON.stringify({ dialog: !!document.querySelector('.modal.show'), backdrops: document.querySelectorAll('.modal-backdrop').length,
    headerInReach: !!(top && (top === a || a.contains(top))), pageHeldStill: document.body.style.overflow === 'hidden' });
})"""

# the open dialog's own closing button pressed (Close, Cancel, OK), with no wait for what follows
DISMISS_JS = """(() => {
  const m = document.querySelector('.modal.show');
  const b = m ? m.querySelector('[data-bs-dismiss="modal"]') : null;
  if (b) b.click();
  return !!b;
})()"""


async def dialog_now(cdp: Cdp) -> dict | None:
    d = await cdp.js(ep.DIALOG_JS)
    return json.loads(d) if d else None


async def about_first(cdp: Cdp, tool: str, path: Path, out: Path, held: dict, took: float) -> dict:
    """Step 6: About is open when the file's question is ready. ``took``: the seconds from the file being
    chosen to its question, as seen earlier on this page."""
    # (three times what the checks took before, and six seconds at the least: the question has to be
    # ready while About is still up, or the wait for About is not what is tried)
    wait = max(6.0, 3.0 * took + 3.0)
    res: dict = {"checksTookBefore": took, "waitedWithAboutUp": wait}
    await cdp.js(f"document.getElementById('{tool}-nav_about').click()")
    about = None
    for _ in range(40):
        await asyncio.sleep(0.25)
        about = await dialog_now(cdp)
        if about:
            break
    res["about"] = {"title": (about or {}).get("title"), "onTop": (about or {}).get("onTop")}
    await asyncio.sleep(0.8)
    t0 = await choose(cdp, tool, path)
    await asyncio.sleep(wait)
    during = await dialog_now(cdp)
    said = [n["text"] for n in json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())")) if n["at"] >= t0]
    res["whileAboutIsUp"] = {"title": (during or {}).get("title"), "over": json.loads(await cdp.js(f"{OVER_JS}({json.dumps(tool)})")), "said": said}
    await shot(cdp, out / f"{tool}.6-a-file-chosen-while-about-is-up.png")
    # About closed with its own button (where it is still what is up)
    res["aboutClosed"] = await cdp.js(DISMISS_JS)
    asked = None
    for _ in range(60):
        await asyncio.sleep(0.25)
        d = await dialog_now(cdp)
        if d and d.get("title") == QUESTION:
            asked = d
            break
    res["asked"] = asked
    await shot(cdp, out / f"{tool}.6-once-about-is-closed.png")
    if asked:
        await asyncio.sleep(0.8)                    # (a dialog takes no Cancel while it is still fading in)
        await cdp.js(CLOSE_JS)
    else:
        # whatever is up is closed, so that the page can be read
        for _ in range(3):
            if not await cdp.js(DISMISS_JS):
                break
            await asyncio.sleep(1.0)
    await asyncio.sleep(1.5)
    after = await snap(cdp, tool, most=60.0)
    res["after"] = {"over": json.loads(await cdp.js(f"{OVER_JS}({json.dumps(tool)})")), "pageAsItWas": after == held, "warn": await cdp.js(sp.GUARD_JS),
                    "said": [n["text"] for n in json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())")) if n["at"] >= t0]}
    await shot(cdp, out / f"{tool}.6-after-cancel.png")
    return res


# the page's own record of its dialogs: each title as it is put on the page (null: none), with the time.
# A dialog that another replaces in its first moments is on this record, where a look at what is shown
# every so often would miss it
LOG_JS = """(() => {
  if (window.__dialogLog) return window.__dialogLog.length;
  window.__dialogLog = [];
  const note = () => {
    const t = document.querySelector('#shiny-modal .modal-title');
    const title = t ? t.textContent.replace(/\\s+/g, ' ').trim() : null;
    const log = window.__dialogLog;
    if (!log.length || log[log.length - 1].title !== title) log.push({ title, at: Date.now() });
  };
  new MutationObserver(note).observe(document.body, { childList: true, subtree: true });
  note();
  return window.__dialogLog.length;
})()"""


async def dialogs_since(cdp: Cdp, n0: int) -> list:
    """The titles put on the page since the record was ``n0`` long, in order (no dialog left out)."""
    log = json.loads(await cdp.js("JSON.stringify(window.__dialogLog || [])"))
    return [" ".join(e["title"].split())[:48] for e in log[n0:] if e.get("title")]


# EASI's screening started from the Basin pane by a script's click, with no wait for it
START_SCREENING_JS = """(() => {
  const b = document.getElementById('easi-run_screening');
  if (b) b.click();
  return !!b;
})()"""

# SFARI's report asked for from the rail, with no wait for it
REPORT_JS = """(() => {
  const sec = document.querySelector('.staf-section[data-staf-tool="sfari"]');
  const b = sec ? sec.querySelector('[data-report="1"]') : null;
  if (b) b.click();
  return !!b;
})()"""


async def notes_since(cdp: Cdp, t0: int) -> list:
    return [n["text"] for n in json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())")) if n["at"] >= t0]


async def report_meanwhile(cdp: Cdp, tool: str, path: Path, out: Path) -> dict:
    """Step 7 in SFARI: the report asked for, and the file chosen while the report is being prepared."""
    held = await snap(cdp, tool, most=60.0)
    n0 = await cdp.js(LOG_JS)
    res: dict = {"reportAskedFor": await cdp.js(REPORT_JS)}
    t0 = await choose(cdp, tool, path)
    # eight seconds of the page: the dialogs put on it, in the order they came
    await asyncio.sleep(8.0)
    res["seen"] = await dialogs_since(cdp, n0)
    now = await dialog_now(cdp)
    await shot(cdp, out / f"{tool}.7-a-report-asked-for-and-a-file-chosen.png")
    if now and now.get("title") != QUESTION:
        # the report was quicker than the file's checks: it is closed, and the question comes then
        await cdp.js(DISMISS_JS)
        for _ in range(60):
            await asyncio.sleep(0.25)
            now = await dialog_now(cdp)
            if now and now.get("title") == QUESTION:
                break
    res["asked"] = now if now and now.get("title") == QUESTION else None
    if res["asked"]:
        await asyncio.sleep(0.8)                    # (a dialog takes no Cancel while it is still fading in)
        await cdp.js(CLOSE_JS)
    await asyncio.sleep(1.5)
    after = await snap(cdp, tool, most=60.0)
    res["after"] = {"over": json.loads(await cdp.js(f"{OVER_JS}({json.dumps(tool)})")), "pageAsItWas": after == held, "warn": await cdp.js(sp.GUARD_JS),
                    "said": await notes_since(cdp, t0)}
    # the report asked for again opens, as it did before
    res["reportOpensAfter"] = bool(await cdp.js(sp.OPEN_REPORT_JS))
    await shot(cdp, out / f"{tool}.7-the-report-asked-for-again.png")
    await cdp.js(CLOSE_JS)
    return res


async def screening_meanwhile(cdp: Cdp, url: str, path: Path, out: Path, where: tuple) -> dict:
    """Step 7 in EASI: a file chosen while a screening runs (the steps to the screening are those of
    easi_reopen_probe.screen)."""
    lat, lon, zoom = where
    tool = "easi"
    await start(cdp, url, tool)
    res: dict = {"where": [lat, lon, zoom], "file": path.name}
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
    await cdp.js("document.getElementById('easi-delineate').click()")
    head, end = None, time.monotonic() + 600
    while time.monotonic() < end and head is None:
        await asyncio.sleep(2.0)
        head = await cdp.js(BASIN_JS)
    res["basin"] = head
    print(f"easi, a screening: pick {res['pick']!r}, delineate {head!r}", flush=True)
    if not head or head.startswith("error"):
        raise RuntimeError(f"the site was not delineated: {head}")
    await asyncio.sleep(4.0)
    res["warnBefore"] = await cdp.js(sp.GUARD_JS)
    n0 = await cdp.js(LOG_JS)
    # the file chosen, and with its question up the screening started
    t0 = await choose(cdp, tool, path)
    asked = await outcome(cdp, t0, most=60.0)
    first = asked["dialog"] if asked["kind"] == "dialog" and asked["dialog"].get("title") == QUESTION else None
    res["askedFirst"] = first
    res["answeredWith"] = asked["kind"] if not first else None
    report, began = None, time.monotonic()
    if first:
        await shot(cdp, out / "easi.7-the-question-before-the-screening.png")
        await asyncio.sleep(0.8)                    # (the question has appeared)
        res["screeningStarted"] = await cdp.js(START_SCREENING_JS)
        began = time.monotonic()
        # until the screening's report is up, which opens by itself when the screening ends
        while time.monotonic() - began < 900:
            await asyncio.sleep(0.25)
            d = await dialog_now(cdp)
            if ((d or {}).get("title") or "").startswith("EASI Report"):
                report = d
                res["reportAfterSeconds"] = round(time.monotonic() - began, 1)
                break
            text = await cdp.js(ASSESS_JS)
            if text and text.startswith("error"):
                res["screeningError"] = text[:300]
                break
    res["report"] = {"title": (report or {}).get("title"), "onTop": (report or {}).get("onTop")} if report else None
    if report:
        await asyncio.sleep(1.5)
        await shot(cdp, out / "easi.7-the-report-in-the-question-s-place.png")
        res["overWhileReport"] = json.loads(await cdp.js(f"{OVER_JS}({json.dumps(tool)})"))
        # the report closed with its own button
        await cdp.js(DISMISS_JS)
    back = None
    for _ in range(80):
        await asyncio.sleep(0.25)
        d = await dialog_now(cdp)
        if d and d.get("title") == QUESTION:
            back = d
            break
    res["askedAgain"] = back
    if back:
        await shot(cdp, out / "easi.7-the-question-again.png")
        await asyncio.sleep(0.8)                    # (a dialog takes no Cancel while it is still fading in)
        await cdp.js(CLOSE_JS)
    await asyncio.sleep(2.0)
    # every dialog put on the page from the moment the screening was started, in order
    res["seen"] = await dialogs_since(cdp, n0)
    page = await snap(cdp, tool, most=60.0)
    res["after"] = {"over": json.loads(await cdp.js(f"{OVER_JS}({json.dumps(tool)})")), "warn": await cdp.js(sp.GUARD_JS), "said": await notes_since(cdp, t0),
                    "worksheet": page.get("worksheet"), "head": page.get("head")}
    await shot(cdp, out / "easi.7-after-cancel.png")
    res["errors"] = cdp.errors()
    print(f"easi, a screening: dialogs in the order they came {res['seen']}; the question again once the report was closed: {bool(res['askedAgain'])}; "
          f"left {res['after']['over']}", flush=True)
    return res


# the header's About pressed as the keyboard presses it (a click the page's own script makes: the mouse
# cannot reach the header under a dialog's backdrop)
ABOUT_JS = """((tool) => {
  const a = document.getElementById(tool + '-nav_about');
  if (a) a.click();
  return !!a;
})"""


async def about_over(cdp: Cdp, tool: str, path: Path, out: Path) -> dict:
    """Step 8: About opened over the question."""
    held = await snap(cdp, tool, most=60.0)
    n0 = await cdp.js(LOG_JS)
    t0 = await choose(cdp, tool, path)
    asked = await outcome(cdp, t0, most=60.0)
    res: dict = {"asked": asked}
    if asked["kind"] == "dialog" and asked["dialog"].get("title") == QUESTION:
        res["aboutPressed"] = await cdp.js(f"{ABOUT_JS}({json.dumps(tool)})")
        await asyncio.sleep(1.5)
        during = await dialog_now(cdp)
        res["whileAboutIsUp"] = {"title": (during or {}).get("title"), "onTop": (during or {}).get("onTop"),
                                 "over": json.loads(await cdp.js(f"{OVER_JS}({json.dumps(tool)})"))}
        await shot(cdp, out / f"{tool}.8-about-opened-over-the-question.png")
        await cdp.js(DISMISS_JS)                    # About's own Close
        back = None
        for _ in range(60):
            await asyncio.sleep(0.25)
            d = await dialog_now(cdp)
            if d and d.get("title") == QUESTION:
                back = d
                break
        res["askedAgain"] = back
        await shot(cdp, out / f"{tool}.8-once-about-is-closed.png")
        if back:
            await asyncio.sleep(0.8)                # (a dialog takes no Cancel while it is still fading in)
            await cdp.js(CLOSE_JS)
    for _ in range(3):
        # (whatever is still up is closed, so that the page can be read)
        if not await cdp.js(DISMISS_JS):
            break
        await asyncio.sleep(1.0)
    await asyncio.sleep(1.5)
    after = await snap(cdp, tool, most=60.0)
    res["seen"] = await dialogs_since(cdp, n0)
    res["after"] = {"over": json.loads(await cdp.js(f"{OVER_JS}({json.dumps(tool)})")), "pageAsItWas": after == held, "warn": await cdp.js(sp.GUARD_JS),
                    "said": await notes_since(cdp, t0)}
    await shot(cdp, out / f"{tool}.8-after-cancel.png")
    return res


async def start(cdp: Cdp, url: str, tool: str) -> None:
    """The tool's page, loaded and at rest, with the watcher of its notices in it."""
    await cdp.call("Page.navigate", url=f"{url}/?tool={tool}&capture=1")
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


async def snap(cdp: Cdp, tool: str, most: float = 150.0) -> dict:
    """The page once it has stood still (three readings alike, a second apart)."""
    last, same, began = None, 0, time.monotonic()
    while time.monotonic() - began < most:
        await asyncio.sleep(1.0)
        now = await cdp.js(f"{SNAP_JS}({json.dumps(tool)})")
        same = same + 1 if now == last else 0
        last = now
        if same >= 3:
            break
    return json.loads(last or "{}")


async def choose(cdp: Cdp, tool: str, path: Path) -> int:
    """The file chosen in the header's Open; returns the page's clock at that moment."""
    t0 = await cdp.js("window.__easiProbe.now()")
    doc = await cdp.call("DOM.getDocument", depth=0)
    node = await cdp.call("DOM.querySelector", nodeId=doc["root"]["nodeId"], selector=f"#{tool}-load_session")
    await cdp.call("DOM.setFileInputFiles", files=[str(path.resolve())], nodeId=node["nodeId"])
    return t0


async def outcome(cdp: Cdp, t0: int, most: float = 120.0) -> dict:
    """What the page does first after a file is chosen: a dialog, or a notice that the file was loaded or
    was not."""
    began = time.monotonic()
    while time.monotonic() - began < most:
        await asyncio.sleep(0.4)
        d = await cdp.js(ep.DIALOG_JS)
        if d:
            return {"kind": "dialog", "dialog": json.loads(d), "afterSeconds": round(time.monotonic() - began, 1)}
        said = [n for n in json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())")) if n["at"] >= t0]
        for n in said:
            if n["text"].startswith("Assessment loaded"):
                return {"kind": "loaded", "notice": n["text"], "afterSeconds": round(time.monotonic() - began, 1)}
            if n["text"].startswith("Could not load assessment"):
                return {"kind": "refused", "notice": n["text"], "afterSeconds": round(time.monotonic() - began, 1)}
    return {"kind": "nothing", "afterSeconds": round(time.monotonic() - began, 1)}


async def until_loaded(cdp: Cdp, tool: str, t0: int, first: dict) -> dict:
    """From the first thing the page did to the file being on the page: a Draft's notice is accepted and
    what Open says of the file is closed, as a person who means to open it would. Returns what was met."""
    met, got = [], first
    for _ in range(6):
        if got["kind"] == "dialog":
            title = got["dialog"].get("title")
            met.append(title)
            if title == "Draft assessment":
                await cdp.js(f"document.getElementById('{tool}-draft_accept').click()")
                await asyncio.sleep(1.0)
            elif title in (QUESTION, "File not opened"):
                return {"loaded": False, "met": met}
            else:
                await cdp.js(CLOSE_JS)
            said = [n for n in json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())")) if n["at"] >= t0]
            if any(n["text"].startswith("Assessment loaded") for n in said) and not await cdp.js(ep.DIALOG_JS):
                return {"loaded": True, "met": met}
            got = await outcome(cdp, t0, most=60.0)
            continue
        return {"loaded": got["kind"] == "loaded", "met": met, "last": got}
    return {"loaded": False, "met": met}


async def edit(cdp: Cdp, tool: str) -> dict | None:
    """One entry changed, as a person changes it."""
    if tool == "easi":
        for i in range(20):
            got = await cdp.js(f"{ep.OVERRIDE_JS}({i})")
            if got:
                return json.loads(got)
        return None
    if tool == "sfari":
        got = await cdp.js(f"{sp.SCORE_JS}(0, 6, 7)")
        return json.loads(got) if got else None
    for i in (0, 9, 1, 2, 3, 4, 5):
        got = await cdp.js(f"{dp.CHANGE_JS}({i})")
        if got:
            return json.loads(got)
    return None


async def run_tool(cdp: Cdp, url: str, tool: str, path: Path, refused: Path, out: Path) -> dict:
    res: dict = {"tool": tool, "file": path.name, "refusedFile": refused.name}
    await start(cdp, url, tool)
    res["build"] = json.loads(await cdp.js(ep.BUILD_JS))
    # 1. the file opened on a page with nothing unsaved
    t0 = await choose(cdp, tool, path)
    first = await outcome(cdp, t0)
    res["firstOpen"] = {"first": first, **(await until_loaded(cdp, tool, t0, first))}
    clean = await snap(cdp, tool)
    res["clean"] = {"worksheet": clean.get("worksheet"), "head": clean.get("head"), "chars": len(clean.get("text", ""))}
    res["warnAfterOpen"] = await cdp.js(sp.GUARD_JS)
    await shot(cdp, out / f"{tool}.1-opened.png")
    # 2. one entry changed, and the file chosen again
    res["edit"] = await edit(cdp, tool)
    await asyncio.sleep(1.0)
    res["warnAfterEdit"] = await cdp.js(sp.GUARD_JS)
    before = await snap(cdp, tool, most=60.0)
    res["editShows"] = before != clean
    t1 = await choose(cdp, tool, path)
    asked = await outcome(cdp, t1)
    res["chosenOverUnsaved"] = asked
    await shot(cdp, out / f"{tool}.2-chosen-over-unsaved-work.png")
    if asked["kind"] == "dialog" and asked["dialog"].get("title") == QUESTION:
        # 3. Cancel, once the question has appeared (a dialog takes no Cancel while it is still fading in)
        await asyncio.sleep(0.8)
        await cdp.js(CLOSE_JS)
        await asyncio.sleep(1.5)
        after = await snap(cdp, tool, most=60.0)
        said = [n["text"] for n in json.loads(await cdp.js("JSON.stringify(window.__easiProbe.notes())")) if n["at"] >= t1]
        res["cancel"] = {"pageAsItWas": after == before, "warn": await cdp.js(sp.GUARD_JS), "said": said, "dialogLeft": bool(await cdp.js(ep.DIALOG_JS))}
        await shot(cdp, out / f"{tool}.3-after-cancel.png")
        # 4. chosen once more, and "Open the file"
        t2 = await choose(cdp, tool, path)
        again = await outcome(cdp, t2)
        res["chosenAgain"] = again
        if again["kind"] == "dialog" and again["dialog"].get("title") == QUESTION:
            await cdp.js(f"document.getElementById('{tool}-confirm_open').click()")
            # until the question has gone from the page (pressed while it fades in, it closes once it has appeared)
            for _ in range(60):
                await asyncio.sleep(0.25)
                d = await dialog_now(cdp)
                if not d or d.get("title") != QUESTION:
                    break
            nxt = await outcome(cdp, t2)
            done = await until_loaded(cdp, tool, t2, nxt)
            now = await snap(cdp, tool)
            res["open"] = {"loaded": done["loaded"], "met": done.get("met"), "pageIsTheFile": now == clean, "warn": await cdp.js(sp.GUARD_JS)}
            await shot(cdp, out / f"{tool}.4-after-open-the-file.png")
    else:
        # nothing was asked: what became of the work
        if asked["kind"] == "dialog":
            await until_loaded(cdp, tool, t1, asked)
        now = await snap(cdp, tool)
        res["notAsked"] = {"fileOpened": asked["kind"] == "loaded" or now == clean, "workKept": now == before, "warn": await cdp.js(sp.GUARD_JS)}
    # 5. an entry changed again, and a file the tool refuses chosen
    res["edit2"] = await edit(cdp, tool)
    await asyncio.sleep(1.0)
    held = await snap(cdp, tool, most=60.0)
    res["warnBeforeRefused"] = await cdp.js(sp.GUARD_JS)
    t3 = await choose(cdp, tool, refused)
    no = await outcome(cdp, t3, most=40.0)
    res["refused"] = no
    await shot(cdp, out / f"{tool}.5-a-file-it-refuses.png")
    if no["kind"] == "dialog":
        await cdp.js(CLOSE_JS)
        await asyncio.sleep(1.0)
    still = await snap(cdp, tool, most=60.0)
    res["afterRefused"] = {"pageAsItWas": still == held, "warn": await cdp.js(sp.GUARD_JS)}
    # 6. About open when the question is ready
    res["aboutFirst"] = await about_first(cdp, tool, path, out, still, max(float(asked.get("afterSeconds") or 0), float((res.get("chosenAgain") or {}).get("afterSeconds") or 0)))
    # 7. in SFARI: a report asked for a moment before the file is chosen
    if tool == "sfari":
        res["reportMeanwhile"] = await report_meanwhile(cdp, tool, path, out)
    # 8. About opened over the question
    res["aboutOver"] = await about_over(cdp, tool, path, out)
    res["errors"] = cdp.errors()
    q = asked["dialog"].get("title") if asked["kind"] == "dialog" else asked["kind"]
    ab = res["aboutFirst"]
    print(f"{tool}: over unsaved work the page answered with {q!r}; cancel {res.get('cancel')}; open {res.get('open')}; "
          f"a refused file: {no['kind']}, page as it was {res['afterRefused']['pageAsItWas']}; with About up: on the page "
          f"{ab['whileAboutIsUp']['title']!r}, then {(ab.get('asked') or {}).get('title')!r}, left {ab['after']['over']}", flush=True)
    return res


def checks(res: dict) -> list:
    out: list = []

    def add(cid: str, what: str, ok, detail: str) -> None:
        out.append({"id": cid, "stage": "ASK", "what": what, "passed": bool(ok), "detail": detail})

    for tool, r in (res.get("tools") or {}).items():
        name, up = NAMES[tool], tool.upper()
        if r.get("probeError"):
            add(f"ASK-{up}-00", f"{name}: the steps could be run", False, r["probeError"][:300])
            continue
        fo = r.get("firstOpen") or {}
        add(f"ASK-{up}-01", f"{name}: with nothing unsaved, a file opens with no question",
            fo.get("loaded") and QUESTION not in (fo.get("met") or []) and r.get("warnAfterOpen") is False,
            f"met on the way: {fo.get('met') or 'no dialog'}; the page would ask before it is left: {r.get('warnAfterOpen')}")
        asked = r.get("chosenOverUnsaved") or {}
        d = asked.get("dialog") or {}
        is_q = asked.get("kind") == "dialog" and d.get("title") == QUESTION
        text = " ".join(d.get("lines") or [d.get("text", "")])
        add(f"ASK-{up}-02", f"{name}: with unsaved work on the page, Open asks first, names the file, and offers Cancel and Open the file",
            is_q and d.get("onTop") and r["file"] in text and "not saved" in text and d.get("buttons") == ["Cancel", "Open the file"]
            and r.get("warnAfterEdit") is True and r.get("editShows"),
            (f"the page asked: {text[:220]} [{', '.join(d.get('buttons') or [])}]" if is_q
             else f"nothing was asked ({asked.get('kind')}: {(asked.get('notice') or d.get('title') or '')[:80]}); "
                  f"the file opened: {(r.get('notAsked') or {}).get('fileOpened')}, the work kept: {(r.get('notAsked') or {}).get('workKept')}")
            + f"; unsaved before the file was chosen: {r.get('warnAfterEdit')}")
        c = r.get("cancel") or {}
        add(f"ASK-{up}-03", f"{name}: Cancel leaves the page as it was, its work still unsaved, and nothing says the file was loaded",
            is_q and c.get("pageAsItWas") and c.get("warn") is True and not c.get("dialogLeft") and not any(s.startswith("Assessment loaded") for s in c.get("said") or []),
            f"page as it was: {c.get('pageAsItWas')}; still unsaved: {c.get('warn')}; said meanwhile: {c.get('said') or 'nothing'}" if c
            else "there was no question to cancel")
        o = r.get("open") or {}
        add(f"ASK-{up}-04", f"{name}: Open the file puts the file on the page, and nothing is unsaved",
            is_q and o.get("loaded") and o.get("pageIsTheFile") and o.get("warn") is False,
            f"loaded: {o.get('loaded')}; the page is the file as first opened: {o.get('pageIsTheFile')}; unsaved: {o.get('warn')}; met on the way: {o.get('met') or 'no dialog'}" if o
            else "there was no question to answer")
        no = r.get("refused") or {}
        nd = no.get("dialog") or {}
        refused_said = (no.get("kind") == "refused") or (no.get("kind") == "dialog" and nd.get("title") == "File not opened")
        ar = r.get("afterRefused") or {}
        add(f"ASK-{up}-05", f"{name}: a file the tool refuses is refused with no question, and the page is as it was",
            refused_said and ar.get("pageAsItWas") and ar.get("warn") is True and r.get("warnBeforeRefused") is True,
            f"the page answered with {(nd.get('title') or no.get('notice') or no.get('kind'))!r}: "
            f"{(' '.join(nd.get('lines') or []) or no.get('notice') or '')[:160]}; page as it was: {ar.get('pageAsItWas')}; still unsaved: {ar.get('warn')}")
        ab = r.get("aboutFirst") or {}
        during, q6, left = ab.get("whileAboutIsUp") or {}, ab.get("asked") or {}, ab.get("after") or {}
        over = left.get("over") or {}
        a_title = (ab.get("about") or {}).get("title")
        add(f"ASK-{up}-06", f"{name}: a question that is ready while About is open waits for About to close, and leaves nothing over the page",
            bool(a_title) and a_title != QUESTION and during.get("title") == a_title and (during.get("over") or {}).get("backdrops") == 1 and not during.get("said")
            and q6.get("title") == QUESTION and q6.get("onTop") and r["file"] in " ".join(q6.get("lines") or [])
            and over.get("dialog") is False and over.get("backdrops") == 0 and over.get("headerInReach") and not over.get("pageHeldStill")
            and left.get("pageAsItWas") and left.get("warn") is True and not any(s.startswith("Assessment loaded") for s in left.get("said") or []),
            f"About up: {a_title!r}; {ab.get('waitedWithAboutUp')} s after the file was chosen (its checks took {ab.get('checksTookBefore')} s before), on the page: "
            f"{during.get('title')!r} ({(during.get('over') or {}).get('backdrops')} backdrop(s)); "
            f"once About was closed: {q6.get('title')!r}; after Cancel: {over}; page as it was: {left.get('pageAsItWas')}; still unsaved: {left.get('warn')}; "
            f"said meanwhile: {left.get('said') or 'nothing'}")
        if "reportMeanwhile" in r:
            rm = r["reportMeanwhile"]
            q7, a7 = rm.get("asked") or {}, rm.get("after") or {}
            o7 = a7.get("over") or {}
            seen = rm.get("seen") or []
            add(f"ASK-{up}-07", f"{name}: a report that was being prepared does not open in the question's place, and opens when it is asked for again",
                rm.get("reportAskedFor") and q7.get("title") == QUESTION and q7.get("onTop") and r["file"] in " ".join(q7.get("lines") or [])
                and (seen[:1] != [QUESTION] or seen == [QUESTION])
                and o7.get("dialog") is False and o7.get("backdrops") == 0 and o7.get("headerInReach")
                and a7.get("pageAsItWas") and a7.get("warn") is True and not any(s.startswith("Assessment loaded") for s in a7.get("said") or [])
                and rm.get("reportOpensAfter"),
                f"dialogs put on the page in the eight seconds after, in order: {seen or 'none'} "
                f"({'the question came first, and no report in its place' if seen == [QUESTION] else 'no dialog came' if not seen else 'the report was the quicker, so the ended report was not what was tried' if seen[0] != QUESTION else 'a dialog took the place of the question'}); "
                f"asked: {q7.get('title')!r}; after Cancel: {o7}; "
                f"page as it was: {a7.get('pageAsItWas')}; still unsaved: {a7.get('warn')}; said meanwhile: {a7.get('said') or 'nothing'}; "
                f"the report asked for again opens: {rm.get('reportOpensAfter')}")
        ao = r.get("aboutOver") or {}
        q8, w8, b8, a8 = (ao.get("asked") or {}).get("dialog") or {}, ao.get("whileAboutIsUp") or {}, ao.get("askedAgain") or {}, ao.get("after") or {}
        o8 = a8.get("over") or {}
        s8 = ao.get("seen") or []
        add(f"ASK-{up}-08", f"{name}: About opened over the question takes its place, and the question is on the page again once About is closed",
            q8.get("title") == QUESTION and ao.get("aboutPressed") and bool(w8.get("title")) and w8.get("title") != QUESTION and w8.get("onTop")
            and (w8.get("over") or {}).get("backdrops") == 1
            and b8.get("title") == QUESTION and b8.get("onTop") and r["file"] in " ".join(b8.get("lines") or [])
            and len(s8) == 3 and s8[0] == QUESTION and s8[2] == QUESTION and s8[1] != QUESTION
            and o8.get("dialog") is False and o8.get("backdrops") == 0 and o8.get("headerInReach") and not o8.get("pageHeldStill")
            and a8.get("pageAsItWas") and a8.get("warn") is True and not any(s.startswith("Assessment loaded") for s in a8.get("said") or []),
            (f"dialogs put on the page, in order: {s8 or 'none'}; with About opened over the question: {w8.get('title')!r} ({(w8.get('over') or {}).get('backdrops')} backdrop(s)); "
             f"once About was closed: {b8.get('title')!r}; after Cancel: {o8}; page as it was: {a8.get('pageAsItWas')}; still unsaved: {a8.get('warn')}; "
             f"said meanwhile: {a8.get('said') or 'nothing'}") if q8.get("title") == QUESTION
            else f"nothing was asked ({(ao.get('asked') or {}).get('kind')}); page as it was: {a8.get('pageAsItWas')}; still unsaved: {a8.get('warn')}; said meanwhile: {a8.get('said') or 'nothing'}")
        if "screening" in r:
            sc = r["screening"]
            if sc.get("probeError"):
                add(f"ASK-{up}-07", f"{name}: a file chosen while a screening runs: the steps could be run", False, sc["probeError"][:300])
                continue
            seen = sc.get("seen") or []
            q2, a8 = sc.get("askedAgain") or {}, sc.get("after") or {}
            o8 = a8.get("over") or {}
            named = sc.get("file", "") in " ".join(q2.get("lines") or [])
            # the question, the screening's report in its place, and the question again
            took = len(seen) == 3 and seen[0] == QUESTION and seen[1].startswith("EASI Report") and seen[2] == QUESTION
            how = ("the question, the report in its place, the question again" if took
                   else f"nothing was asked ({sc.get('answeredWith')})" if not sc.get("askedFirst")
                   else f"the screening stopped ({sc.get('screeningError')})" if sc.get("screeningError") else "not the order the check is about")
            add(f"ASK-{up}-07", f"{name}: a screening that ends while the question is up opens its report in the question's place, and the "
                "question is on the page again once the report is closed",
                sc.get("warnBefore") is True and sc.get("screeningStarted") and took and (sc.get("report") or {}).get("onTop")
                and q2.get("title") == QUESTION and q2.get("onTop") and named
                and o8.get("dialog") is False and o8.get("backdrops") == 0 and o8.get("headerInReach")
                and a8.get("worksheet") and a8.get("warn") is True and not any(s.startswith("Assessment loaded") for s in a8.get("said") or []),
                f"dialogs put on the page, in order: {seen or 'none'}: {how} (the report {sc.get('reportAfterSeconds')} s after the screening was "
                f"started); before Cancel, on the page: {q2.get('title')!r}; after Cancel: {o8}; the screening is on the page: "
                f"{a8.get('worksheet')}; still unsaved: {a8.get('warn')}; said meanwhile: {[s for s in a8.get('said') or [] if not s.startswith('Computing')] or 'nothing'}")
    return out


async def run(args) -> int:
    ep.PORT = args.port
    out = Path(args.out).resolve()
    out.mkdir(parents=True, exist_ok=True)
    files = {"easi": args.easi, "sfari": args.sfari, "deep": args.deep}
    given = dict((k, Path(v).resolve()) for k, v in files.items() if v)
    res: dict = {"url": args.url, "when": time.strftime("%Y-%m-%d %H:%M:%S"), "tools": {}}
    for tool, path in given.items():
        # (the file a tool refuses: another tool's own)
        other = given.get("sfari" if tool != "sfari" else "easi") or given.get("deep" if tool != "deep" else "easi")
        if other is None or other == path:
            print(f"{tool}: no other tool's file was given for it to refuse", flush=True)
            continue
        try:
            async with Browser(out / "downloads") as cdp:
                res.setdefault("browser", cdp.browser)
                res["tools"][tool] = await run_tool(cdp, args.url, tool, path, other, out)
        except RuntimeError as err:
            res["tools"][tool] = {"tool": tool, "file": path.name, "probeError": str(err)[:600]}
            print(f"{tool}: {err}", flush=True)
        (out / "probe.json").write_text(json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8", newline="\n")
    if args.screening and "easi" in given and "easi" in res["tools"]:
        try:
            async with Browser(out / "downloads") as cdp:
                res["tools"]["easi"]["screening"] = await screening_meanwhile(cdp, args.url, given["easi"], out, args.where)
        except RuntimeError as err:
            res["tools"]["easi"]["screening"] = {"probeError": str(err)[:600]}
            print(f"easi, a screening: {err}", flush=True)
        (out / "probe.json").write_text(json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8", newline="\n")
    res["checks"] = checks(res)
    (out / "probe.json").write_text(json.dumps(res, indent=1, ensure_ascii=False), encoding="utf-8", newline="\n")
    passed = sum(1 for c in res["checks"] if c["passed"])
    for c in res["checks"]:
        print(f"{'pass' if c['passed'] else 'FAIL'}  {c['id']}  {c['what']}  [{c['detail'][:190]}]", flush=True)
    print(f"{passed} of {len(res['checks'])} checks passed; results in {out}", flush=True)
    return 0 if passed == len(res["checks"]) else 1


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("--url", default=LIVE, help="the app's address (default: the published one)")
    ap.add_argument("--out", default=str(HERE / "dist" / "open-asks"))
    ap.add_argument("--easi", default="", help="an assessment EASI saved")
    ap.add_argument("--sfari", default="", help="an assessment SFARI saved")
    ap.add_argument("--deep", default="", help="an assessment DEEP saved")
    ap.add_argument("--screening", action="store_true", help="also choose EASI's file while a screening runs (needs the data host; some minutes)")
    ap.add_argument("--where", type=ep._where, default=(43.68913, -72.255669, 16), help="LAT,LON,ZOOM of the stream that is screened for --screening")
    ap.add_argument("--port", type=int, default=9363, help="the browser's debugging port")
    sys.exit(asyncio.run(run(ap.parse_args())))
