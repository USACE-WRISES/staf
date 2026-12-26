# STAF static web app

EASI, SFARI and DEEP as a static TypeScript app, a section of the STAF website: a clone of the Shiny
STAF app (`apps/staf`) that reads STAF's published data by HTTP range and computes in the browser. The
Shiny apps are untouched. Since 2026-10-18 it is the site's web app: the site's app links open it, and
the Posit Connect STAF app stays up, unlinked, until it is retired (owner). Plan and hand-off:
`notes/2026-10-06_STAF_Static_Web_App/` (local only).

Built so far:
- Phase 1: the data layer and the cross-section pulls, with a proof page (`proof.html`).
- Phase 3, under way:
  - the page itself (`index.html`): the Shiny STAF app's header and EASI | SFARI | DEEP switch, each
    tool's Identify card, About and Help;
  - the map: USGS basemaps, NHD overlay, Layers, legend, scale, zoom cue, readout, and DEEP's
    assessment regions;
  - the stream lines from zoom 14, split by the click rule, with StreamCat coverage;
  - the pick: a click, typed coordinates or a place search snaps to a stream, marks it and finds the
    StreamCat reach, as each tool does;
  - Delineate and the Basin step: the watershed, the assessment reach and the Basin card in each
    tool, computed in the browser by a port of the STAF site engine.
  - Next: the Assessment step (the metric families, then each tool's worksheet).

## On the STAF website

The owner's choice (2026-10-11): the app lives in this repo and is served by the existing STAF website
(GitHub Pages, Jekyll from `docs/`) as a part of its own.

- `npm run build` writes the app into **`docs/app/`**, served at https://usace-wrises.github.io/staf/app/.
  - The folder is generated: never edit it. Rebuild and commit it with its source.
  - Pushing it to `main` publishes it with the rest of the website.
- **Jekyll copies it as is:** a full site build on 2026-10-11 gave all 13 files byte for byte.
  - `scripts/after-build.mjs` fails the build on anything Jekyll would skip or render: names starting
    with `_` or `.`, Markdown, or a file starting with front matter.
  - It also writes `GENERATED.txt`.
- **The app reads its data from the Hugging Face mirror,** so the website stays small (about 2 MB
  for the app, most of it the Shiny page's stylesheets and fonts).
- **The site's app links open it** (the owner, 2026-10-18): `docs/_data/apps.yml`'s EASI, SFARI and
  DEEP urls (`?tool=`), so the Apply STAF page, the home page, the tier pages and the `/easi/`,
  `/sfari/` and `/deep/` addresses all lead here. Each Shiny app's `STAF_LINKS` mirrors them, and
  StreamCurves opens a library version here (`?tool=deep&assessment=<id>@<N>`).

## The page: the Shiny app's look, in the app's own copies

The static page is the Shiny STAF app's page drawn without Shiny, so it looks the same pixel for pixel
(the parity captures below). **The app keeps its own copy of everything it takes from the Shiny apps**
(the owner, 2026-10-11: the Posit Connect app will be retired and removed). Nothing in it reads
`apps/easi`, `apps/sfari`, `apps/deep`, `apps/staf` or `libs/staf_workbook`, at build time or in the
browser.

- **`page/`** is Vite's public folder: the files the page serves as is, copied into `docs/app/`
  unchanged. It holds:
  - each tool's stylesheet (on only while that tool is shown) and DEEP's `deep.css`;
  - the shared `staf.css` and `metric-rows.css`, and the shell's `staf-shell.css` and favicon;
  - the shared page scripts (`js/`);
  - py-shiny's Bootstrap build with its fonts (latin), `fill.css` and `shinywidgets.css`;
  - Leaflet's stylesheet, without its rules for Internet Explorer 8 and older (they carry IE's script
    hooks, which network filters treat as attacks);
  - two short files of the Jupyter widget rules the Shiny maps take from ipyleaflet
    (`css/shiny/jupyter.css`, `jupyter-leaflet.css`, written here).
  - The map's three stylesheets (those two and Leaflet's) are written into the page as style
    elements, where the Shiny page has them. As a separate file, Leaflet's stylesheet did not reach
    the page on the USACE network's isolated browsing (CBII, 2026-10-12): the tiles sat out of place
    and the map's controls were gone.
- **`parity/copy_page.py`** made those copies. `page-sources.json` records each one's source and its
  sha256.
  - While the Shiny apps exist, `copy_page.py --check` reports any source that changed since the copy
    (copy again to follow it).
  - It never overwrites a copy edited here (`--force` does).
  - Once the Shiny apps are gone, `page/` is the source: edit it directly.
- **Markup** (`src/app/markup.ts`): the header and each tool's section with the Shiny page's elements,
  classes and ids (`easi-lat`), wrappers included, since the stylesheets select on them. It is written
  into `index.html` when the page is built or served (`site.ts`, which also writes the stylesheets in
  the Shiny page's order), so it paints before any script runs.
- **Page scripts:** the plain JavaScript the Shiny apps share runs unchanged: `staf-ns.js`, the legend
  dock, the place search, coordinate entry, tooltips and DEEP's `coverage.js`. They call
  `Shiny.setInputValue` and `Shiny.addCustomMessageHandler`, which `src/app/shim.ts` answers inside the
  page. No Shiny, no server, no Python.
- **The map** (`src/app/map.ts`): Leaflet 1.9.4 (ipyleaflet's version), built as ipyleaflet builds the
  Shiny map. The attribution names Leaflet where the Shiny map names ipyleaflet; that corner is the one
  difference in the captures.
- **About and Help** (`src/app/content/dialogs.json`): each tool writes them in its `app.py`, so they
  were captured from the running Shiny app (`parity/capture.py --app shiny` writes them again).
- **DEEP's regions** are `library/deep-regions.json` in the data layout.
  - `tools/staf-web-data/webdata/deep_regions.py` writes it from the library release with DEEP's rules,
    carried there: eligibility, hidden assessments, the default version.
  - Its test holds it equal to DEEP's own list while `apps/deep` exists.

## The data

The app reads the browser layout of STAF's releases (`tools/staf-web-data`): `staf-data-current` (the
bundle), `staf-xs-current` (the cross-section grid) and `library`. They are mirrored to the Hugging Face
dataset `huggingface.co/datasets/gtmenichino/staf-data`, because a browser can't read GitHub release
downloads (no CORS header). `web-manifest.json` maps each logical file to a content-hashed one.

- `src/data/range.ts` holds every range read to the bytes it asked for. A short body arrived with no
  error in testing (3 of 213 reads in one test browser), so a failed read is read again,
  bypassing the HTTP cache. A dropped connection is read again too. A host that refuses for now (429,
  503) is asked again after growing waits, for up to 6 minutes.
- `src/data/source.ts` reuses the address Hugging Face redirects a file to. Big files go to its CDN,
  which isn't rate-limited, so a file costs one rate-limited request an hour.
- `src/data/parquet.ts` and `src/data/lines.ts` read parquet footers, row groups and flowlines with
  hyparquet.

## Stream lines

From zoom 14 each tool draws the streams of the view as the Shiny tools do (`src/app/streams.ts`):

- **When to fetch:** once the view settles, a padded box around its centre (`src/streams/viewport.ts`)
  is fetched if the view has left the last one. The Shiny app waits 0.5 s for the view to settle; the
  static app waits 0.25 s.
- **Reading** (`src/streams/network.ts`): the box's NHDPlus HR and NHDPlus V2 lines are read from the
  bundle by range, as `site_engine/_hrslim/reader2.py` does. The Shiny SFARI and DEEP ask the USGS
  fabric service for the V2 lines; the static app reads the bundle's, as EASI does.
- **Splitting** (`src/streams/display.ts`, `geom.ts`): the HR lines are split by the click rule against
  the V2 lines (150 ft in EPSG:5070). This is `network_display.py` step for step, with GEOS's
  arithmetic (`geom.ts`) and PROJ's Conus Albers both ways (`src/xs/projExact.ts`).
- **Checked against the Python:**
  - `parity/make_stream_fixtures.py` writes three views' inputs and displays from EASI's own code
    (`tests/fixtures/streams_ref.json`).
  - `tests/streams.test.ts` holds the split to them feature for feature and coordinate for
    coordinate.
  - `tests/network.test.ts` holds the reader to them when the local layout is there.
  - `parity/capture.py --view 43.6858,-72.2367,16 [--coverage]` with `compare.py`: pixel-identical to
    the Shiny tools, coverage on and off (2026-10-11).
- **Speed:** a new region at zoom 14 drew in 0.8 to 1.0 s from the local layout, settle included. The
  split itself takes about 26 ms for 857 HR lines.
- **A failed read** is asked again after 15, 30 and 60 s, then the legend offers Try again, as the
  Shiny tools do when the USGS service doesn't answer.

## The pick (Identify)

A click at the stream zoom, typed coordinates or a found place work as in each Shiny tool
(`src/app/identify.ts`):

- **EASI** (`app.py _handle_click`): a click within 150 ft of a V2 line takes that reach, pinned on the
  HR line the map draws. A click on an HR line alone is routed to the nearest covered reach downstream
  (`routing.route_from_hr`), and the pane shows EASI's card ("Downstream reach: ...").
- **SFARI and DEEP:** every click pins the HR line, and the reach is found in the background by the
  engine's rule (`anchor.classify_click`).
- **Engine pieces** (`src/engine/`):
  - `snap.ts`: the nearest point on lines, GEOS's DistanceOp step for step.
  - `bundle.ts`: the bundle's catchments, decoded from their shared borders (arcs, zstd step runs);
    a flowline by id or row; the raindrop (the V2 catchment that holds a point names the reach).
  - `anchor.ts`: the anchor payload, key for key.
- **Checked against the Python:** `parity/make_snap_fixtures.py` writes 42 clicks around the three
  stream views (`tests/fixtures/snap_ref.json`).
  - The snaps match within 1e-12 degree.
  - The catchments, raindrops and reach attributes match exactly.
  - EASI's routed anchors match key for key (`tests/snap.test.ts`, `raindrop.test.ts`,
    `anchor.test.ts`).
- **On screen:** `parity/capture.py --click LAT,LON` picks in both apps.
  - Picks on a covered stream and on a routed one (with coverage) showed the same status lines in all
    three tools.
  - EASI and DEEP matched pixel for pixel (one-level colour rounding aside).
  - In SFARI, Shiny drew the glow over the point (an ipyleaflet timing artefact); the static app keeps
    the point on top, as SFARI's code intends.
- **Kept from Shiny's map:** the glow and route land in Leaflet's overlay pane (ipyleaflet applies a
  pane only after a layer is made), and the point is listed in Layers as "Selected point".
- **No live services:** "Find on map" asks Photon only. Shiny then tries Nominatim; the static app
  doesn't.

## Delineate (the Basin step)

Delineate computes the watershed and the assessment reach in the browser, as each Shiny tool does:

- **SFARI and DEEP** run the STAF site engine at the pick (`src/engine/site.ts`, `compute_site` up to
  the metrics):
  - the site: the nearest HR line within 150 ft and its attributes;
  - the HR reach watershed: the breadth-first upstream walk with the interactive budget (3,000
    reaches, 190 hops), the outline of the tree's catchments from their shared borders and the area
    from their cells (`src/engine/dataset.ts`, `outline.ts`; reader2's `watershed`, arcs' `outline`);
  - the reach: the HR mainstem trimmed to the reach length upstream of the snap (`reach.ts`: GEOS's
    line merger, its projection, shapely's substring).
  - Past the budget the engine refuses, and the "Watershed not available" dialog offers the StreamCat
    values, as in Shiny.
- **EASI** (`src/engine/pipeline.ts`, `pipeline.delineate_only`):
  - a covered reach: its NHDPlus V2 basin (the V2 walk, minor divergences included) and its V2 reach;
  - a routed site: the clicked HR stream's reach and its HR reach watershed from the engine.
- **The map** (`src/app/basin.ts`), as `_draw_delineation` draws it:
  - a watershed of more than 1,500 coordinates is simplified for display as GEOS's topology-preserving
    simplifier does (`simplify.ts`, a port of GEOS 3.13.1);
  - the map is framed as ipyleaflet's `fit_bounds` frames it (the center in degrees, then whole zoom
    steps), not as Leaflet's `fitBounds`.
- **DEEP's assessment block** (`src/app/deepAssess.ts`): the assessments whose region holds the point,
  the first one's default version read from the library mirror, and the facts DEEP states.
- **Checked against the Python:** `parity/make_delineate_fixtures.py` delineates five sites from the
  local bundle (`tests/fixtures/delineate_ref.json`, `tests/delineate.test.ts`):
  - the walk's ids, the catchment count, the area, and the outline vertex for vertex;
  - the display simplification, exactly;
  - EASI's result and SFARI's, key for key; the reach within 1e-11 degree (the inverse projection's
    last bits differ between the browser's and Windows' math libraries).
- **On screen:** `parity/capture.py --click LAT,LON --delineate` at Mink Brook (covered) and at a routed
  tributary: all three tools matched the Shiny captures pixel for pixel, the attribution corner aside.
- **Kept from Shiny's map:** the tools put the point back "on top", but ipyleaflet keeps a layer's
  place when it is removed and added in one update, so the Shiny map draws the basin and the reach over
  the point; Layers lists the watershed after the point and not the reach. Both are reproduced.
- **Speed:** a new region's network and catchments (8 MB for 0108) start loading as soon as the pick is
  ready; Delineate then took 0.2 to 0.3 s at Mink Brook (276 reaches). The bundle's zstd is read with
  zstddec (WebAssembly), 10 to 20 times faster than the JavaScript decoder.
- **Not yet:** the metric families (step 5 of the engine; they come with the Assessment step), the
  site's EPA Level III ecoregion (its polygons are not in the published data yet), DEEP's Change
  dialog. A watershed across two regions has the same outline and area as shapely's union, its
  vertices possibly in another order.

## The Assessment step

- **SFARI** (`src/tools/sfari/`): the 22 evidence adapters from the bundle, the worksheet, scoring and
  suggestions. `parity/make_sfari_fixtures.py` + `tests/sfari.test.ts`.
- **DEEP** (`src/tools/deep/`): the measured values, curves, coverage interval, the prefill and the
  method texts. `parity/make_deep_fixtures.py` + `tests/deep.test.ts`.
- **EASI** (`src/tools/easi/`): the adopted method package read from the library mirror (digests
  checked), the 20 adapters, the evaluator and the rollup, the worksheet and the report.
  `parity/make_easi_fixtures.py` + `tests/easi.test.ts` (random evaluations, criteria, cross-section math,
  plot figures, five whole screenings and the prefetch).
- **Scenarios** (`src/shared/scenarios.ts`) for all three. `parity/make_scenario_fixtures.py`.
- **EASI's cross-section card** (`xscard.ts`): the reach's nine grid sections with their numbers. A
  section's profile is drawn (`xsplot.ts`, plotly.js 3.6.0, plotly.py's figure) when the release stores
  it, or after the assessor presses **Pull from 3DEP**: pulls are never automatic. A pulled profile gives
  the grid's own numbers.
  - The report's cross-section has the same button when the section it shows has no profile. A pull
    there draws the section in the report and in its PDF, and the card shows it too.
  - The release stores one profile per segment, and the report's section (the one nearest the reach
    medians) is that one for only about 6 to 14% of reaches (13.5%, 5.9% and 12.5% of nine-section
    reaches in 0108, 0710 and 0303, measured 2026-10-18). Most reports offer the pull, and the finished
    national grid doesn't change that.
- **EASI's report image** (`xsimage.ts`): matplotlib's figure (`easi/xsplot.py`) drawn on a canvas with
  DejaVu Sans at matplotlib's hinted text metrics (`content/easi/xsplot-text.json` and
  `page/fonts/dejavu-sans.woff2`, from `copy_page.py`). `parity/make_xsimage_fixtures.py` +
  `tests/xsimage.test.ts` hold its layout to matplotlib's; `parity/xsimage_compare.py` compares the pixels.
- **Files** (`src/files/`, `src/session/`): Save and Open, Get Forms and the report downloads, made in
  the page (the assessment file, CSV, GeoJSON, workbooks, the reportlab PDFs).
- **Save and the leave-page guard** (`files/download.ts` `Built`, `session/guard.ts` `markSavedAs`,
  `app/tool.ts` `saveText`, `tests/save-guard.test.ts`, 2026-12-24), in all three tools: the saved
  work is what the file held, from the moment the browser has the file (the download worker, which
  answers the tab that asked for it, is answered, or the file is saved from the page). The Shiny tools
  mark the work saved before the file is written, and so did this app: a Save whose file could not be
  made left the page with nothing to warn about. The site, the work and the file's text are taken
  together, after every wait, so an entry made or a site picked while the file is on its way is not
  counted as saved. What the page cannot know: what becomes of the file once the browser has it (a
  save dialog cancelled, a full disk), and, once the worker has asked for a file, whether the tab it
  answers is still open. SFARI's guard compares what is entered (`sfari/worksheet.ts` `enteredWork`):
  an empty note, a rating taken back, a list of no photos and a record with nothing in it are the same
  work as no entry at all, the same entries compare the same whatever order they were made in (a score
  taken back and given again is the work it was), and a photo is told by its id and its size, so the
  guard does not read every image through after every entry.
- **Open asks before it replaces unsaved work** (`app/tool.ts` `confirmReplace`, `session/dialogs.ts`
  `replaceDialog`, `session/guard.ts` `dirty`, 2026-12-26), in all three tools, the web app's own: the
  Shiny tools put the file in place of the work with nothing asked, and so did this app. While the page
  holds work the leave-page guard counts as unsaved, a file that has passed every check is held until
  the assessor answers "Open this file?". The question names the tool and the file, says what the file
  replaces, as New's question does, and that the way to keep the work is to cancel and Save. Cancel
  (or Escape, or a click beside the question) leaves the page as it was, its work as unsaved as it
  was. "Open the file" goes on: in DEEP to a Draft's own notice, where the file holds one. Nothing is
  asked where nothing is unsaved, and nothing for a file that is refused, which would have replaced
  nothing. A page cleared meanwhile (New, Clear) ends an Open that was asking, and so does the
  question for another file. Only a press answers the question, once it has closed. Cancel, Escape
  and a click beside it count from the moment it is on the page, also while it is still fading in,
  and Cancel wins: it takes back an "Open the file" pressed in the same moment, and "Open the file"
  does nothing once the question is closing. The question ends a report that was being prepared, as
  New's question does, so that the report does not open in its place. A question that goes from the
  page with no press was not answered, and comes back: when a dialog took its place (what the page
  raises by itself, EASI's report when a screening ends meanwhile, DEEP's Draft notice for the page's
  own site, "Watershed not available"; and About and Help, which the keyboard reaches until the
  question holds the focus), once that dialog is closed; and when code closed it that closes whatever
  dialog is open (another tool's Clear). The same holds one dialog on in the same Open: a Draft's
  notice, and what Open says it left out ("Opened with changes"), are shown again when another dialog
  took their place. The question waits for a dialog that is open, About and Help included. SFARI
  holds the page for a put-back after the question, so what lands while the question is up is kept.
  And SFARI's guard counts what the cross-section tool attached to the hydraulics metrics
  (`sfari/worksheet.ts` `workFingerprint`): Save writes it, and before, Open and leaving the page
  lost it with nothing asked. Tests: `tests/modal.test.ts` (on Bootstrap's own dialog, over
  `tests/fake-dom.ts`),
  `tests/dialog-sequences.test.ts` (sequences drawn at random), `tests/easi-open-page.test.ts`,
  `tests/sfari-open-site.test.ts`, `tests/deep-open-page.test.ts`; `parity/open_asks_probe.py` holds
  it in a browser in the three tools (seven checks a tool, About open before the question and
  opened over it among them; one more in SFARI, a report asked for a moment before the file is
  chosen; and one more in EASI with `--screening`, a file chosen while a screening runs). Not asked,
  and as before: a new stream
  picked on the Identify step and the pane's Clear, which put an empty page in place of the
  assessment the same way; EASI's Delineate pressed again, which empties its worksheet; and DEEP's
  Change and Use the Draft, which empty every measured value. As before too, EASI and SFARI do not
  put two files chosen one after the other in order: the question is for the one whose checks end
  last, and names it.
  With it, the dialogs themselves (`shared/modal.ts`). Every dialog of the app is shown through it:
  About, Help and the basin's "Watershed not available" each made a wrapper of their own before, so a
  dialog they came up over was left behind, its backdrop over the page and the header. A dialog shown
  in place of another tells that one so (`REPLACED`), and what waits for no dialog (`whenModalClosed`)
  follows the dialog that took the open one's place. A button that closes its dialog through the app
  (`removeModal`: New's, the question's, a Draft's notice, the basin's choice) closes it also when
  pressed while the dialog is still fading in: Bootstrap ignores a hide during the fade, so "Open the
  file" pressed in the dialog's first half second did nothing, and the others did their work and left
  their dialog up. (Cancel, OK, Close and Escape are Bootstrap's own: in that half second they still
  do nothing, and are pressed again. Open's question is the one dialog that takes them itself.) And a
  dialog replaced part way through its fade leaves nothing on the page: Bootstrap's own next step for
  it wrote the word "null" into the page, or stopped on an error.
- **SFARI's Clear score** (`sfari/markup.ts` `scoreCard`, `page/js/sfari/field-review.js`,
  `page/css/sfari/styles.css`, `sfari/worksheet.ts` `fnscore_clear`, 2026-12-24), the web app's own: a
  function's score can be taken back. A slider cannot be moved to no score, so a function once touched
  stayed scored, and nothing on the page could undo it. The score card has a Clear score button at the
  end of its head line while there is a score, so the slider's row is as wide as it was; its place is
  kept while it is hidden. The function's note stays, and a record left with nothing in it goes (a
  note typed and taken out again is nothing): the work is again what it was before the score was
  given, and the page does not ask about it when it is left. Pressed from the keyboard, the slider
  takes the focus the hidden button gives up; after a mouse click it does not, since an arrow key
  would then score the function again. The Shiny SFARI has no such control, so `parity/copy_page.py
  --check` lists the two page files as edited here.
- **SFARI's slider: the score follows the card** (`page/js/sfari/field-review.js` `sendScore`,
  2026-12-24), the web app's own. A browser reports a change of a slider only when a drag ends on
  another value than it began on. An unscored slider rests at 8: dragged away and back in one drag,
  the card read "8" and "scored" while the worksheet held no score, so the index, the count and the
  saved file went without it. The score is now sent whenever it differs from what the worksheet has,
  at the change and at the end of every gesture. And a press on the handle of an unscored slider,
  where it rests, gives that score (before, nothing happened, and 8 could be given only by moving the
  slider away and back in two moves). Only on the handle (`onHandle`): a press elsewhere on the track
  is scored where the browser moves the handle to, and where a browser does not move it for a tap,
  nothing is scored. "On the handle" is 16 pixels to each side of its middle, or half a score's width
  of track where that is more, so that on a wide slider a press just beside the handle, which the
  browser rounds to the score it rests at, counts too. A touch that turns into a scroll scores
  nothing.
- `parity/sfari_reopen_probe.py` drives a browser through SFARI's edit, save and reopen against a
  build: it picks and delineates a site, rates and scores it, adds a photo, a copied scenario and a
  blank one, saves, opens the file again and compares everything a person reads and the report's files;
  edits on a page of its own (copies, a score given and taken back, the slider pressed and dragged
  with the mouse, New and Delete asked and cancelled, Save, whether the page would ask before it
  is left, and a file chosen over unsaved work, cancelled and then opened); then opens some thirty files no
  tool writes, visits every function of every scenario in each that opens, opens each report, saves,
  and opens what Save wrote; chooses the ones that are to be refused over an open assessment; and
  saves once with no capture, through the download worker, as the published app saves.
- **What Open says** (`src/session/opened.ts`, `src/session/sfariOpened.ts`, `src/session/easiOpened.ts`,
  `src/session/deepOpened.ts`, 2026-12-23 and 24): the readers take a file as the Shiny readers do and
  never refuse a scenario list or an entry. A file the tools wrote opens as before, with nothing said.
  For a file changed by hand, damaged, or screened under another method, Open shows a dialog, "Opened
  with changes", naming what it left out or did not use. The Shiny tools say none of this.
  `tests/opened.test.ts`, `tests/sfari-reopen.test.ts`, `tests/easi-opened.test.ts`,
  `tests/easi-reopen.test.ts`, `tests/deep-opened.test.ts`. `tests/sfari-open-page.test.ts` runs
  SFARI's Open, and Save in all three tools, on the page's own paths, and
  `tests/sfari-open-site.test.ts` runs SFARI's Open with the real map parts on a real saved assessment
  (`tests/sfari-page-harness.ts`, `tests/fixtures/sfari/mink-brook.json`).
  - In all three tools: a scenario the reader did not take (a repeated id, no id, a name that cannot be
    used, more than 10), a file saved on a scenario that was not read, and a missing or repeated
    Existing Conditions. The next Save would write the file without them.
  - In SFARI: a function score that is not a whole number from 0 to 15 is left blank, so the index is
    never worked out from it, and the saved value is named. The functions an older file marks Not
    Applicable are named too: the reader drops the mark, so each shows its saved score or is blank.
  - Also in SFARI (`sfariOpened.ts`, `tests/sfari-reopen.test.ts`), each left out or left blank, and
    named:
    - a rating that is not one of SFARI's five or Not Applicable. The worksheet counted such a metric
      as rated, and the report showed it as N/A;
    - a note that is no text, photos that cannot be read, an entry among a metric's photos that is
      no photo, an entry that is no record, and a scenario whose entries are no object. Each stopped a
      function's page, or the report, when the assessor reached it, with nothing said, and after one
      such stop the report no longer opened at all;
    - an entry for a metric or a function SFARI does not have. The two metrics SFARI had until
      2026-09-09 (`RETIRED_METRICS`) are named as what they were, with what the file holds for them
      (the rating, the note's own words on one line, how many photos), so that it can be kept
      elsewhere: a file saved before then is a file SFARI wrote, and Open leaves these entries out;
    - desktop evidence that is no record, or holds something else where SFARI writes text, and a
      record for a metric SFARI does not have. Evidence that cannot be read at all (every record, or
      the whole of it) is left out, and pulled again where the file holds the site's StreamCat reach;
      the dialog says that;
    - a suggested rating that is none of the five SFARI suggests, which is no longer offered.

    Whenever one of these is said, the dialog ends "Saving writes the file without what Open left out
    or left blank." Not said, since nothing is left out: a photo that had no id of its own, or an
    earlier photo's, is given one, so that its Remove takes it and no other.
  - SFARI's count of scored functions takes in SFARI's own twenty and no other entry
    (`sfari/markup.ts` `rollupRail`, `worksheet.ts` `anyScored`). Before, every entry with a score was
    counted: a plan with two functions scored and eighteen entries under other names read "20 / 20
    functions scored", with the report button marked as complete.
  - A SFARI file that cannot be shown whole is refused before Open changes anything, as EASI's and
    DEEP's are, and the reason stays up in a dialog, "File not opened" (`app/tool.ts` `NotOpened`): the
    page goes on showing the assessment it showed, and a notice gone in six seconds would leave nothing
    to say that the chosen file is not what is shown. Refused, in this order:
    - a file that is not text (a workbook picked by mistake, an assessment saved again in another
      encoding), and a file the reader refuses (another tool's, a newer format's, what is no JSON),
      with the reader's own reason as a sentence. (EASI and DEEP say theirs in a notice.);
    - a file that is no assessment at all (`sfariOpened.ts` `notAssessment`): it names no format, does
      not say it is SFARI's, and holds no entries of SFARI's. The reader takes such a file as an older
      SFARI file with nothing in it, as the Shiny reader does, so a report's GeoJSON or a library
      bundle opened as an empty assessment over the one that was open, and the page said "Assessment
      loaded". Every SFARI before the shared format wrote its name and both sets of entries, so
      nothing else makes a file SFARI's: not a schema version (the library's bundles carry one), and
      not a site, evidence, a cross-section or scenarios (its EASI project file holds "evidence");
    - a site SFARI cannot read (`sfariOpened.ts` `siteUnreadable`): its point, its numbers, its names
      and ids are shown, drawn and written as the file holds them, so a value of another kind (a
      drainage area as text, half a point, a point that is no number, or two numbers that are no place
      on the map) is named and the file refused.
      Before, such a file opened, and the Basin card, the cross-section tool or the workbook then
      stopped or wrote what is no value, with nothing said. A number that is no number refuses a file
      only where SFARI reads one: the reader takes `NaN`, as Python's does, since a tool may write one
      where a value could not be worked out;
    - entries with no site to show them for;
    - a site the map cannot draw (`app/tool.ts` `siteDrawable`): its outline (`app/basin.ts`
      `drawable`), and its pick, the point's marker, the dashed route to a reach downstream and the
      lines the pane reads for them (`app/identify.ts` `Identify.drawable`), each made once off the map.
      (EASI's and DEEP's Open do not ask this of their pick: one that cannot be drawn stops theirs
      while the file is put on the page, which clears it, as they were built to);
    - anything the worksheet could not draw or write (`sfari/worksheet.ts` `drawCheck`): every
      scenario's function pages, list, rail, report dialog, CSV and GeoJSON, then Get Forms' list, the
      Compare dialog and the file Save writes, made once on a worksheet that is not on the page. The
      check takes each photo's first bytes and not its image, so a file of many photos does not hold
      the page still for seconds. Not made by the check: the PDFs and the workbook.

    Before, a site whose latitude is text opened over the assessment that was on the page, and its
    report then never opened, with nothing said. Should a file still stop while it is put on the page,
    the assessment that was on the page is put back as it was, its unsaved work as unsaved as it was
    (`sfariPutBack`): the pin where it stood, scenarios named and described on a page that has no site
    yet, and the saved site's own point where the page's lookup had still to find it. Only when that
    fails too is the page cleared, and Open says so, in the dialog as well. Entries that could not be
    checked are not opened on trust either.
  - SFARI's Retry of the StreamCat lookup keeps the site, on the worksheet and in the Identify pane
    (`app/tool.ts` `retry_streamcat`), as the Shiny SFARI's does. Before, it dropped the delineation
    while the worksheet stayed up: entries went on being taken for no site, and Save wrote a file of
    entries and no site, which Open refuses. The worksheet's own two lines for the site (the engine's
    and the lookup's, with its Retry) are drawn again whenever the lookup changes
    (`sfari/worksheet.ts` `sourceChanged`): before, they were drawn with the worksheet and never
    again, so a file whose reach had to be found again read "Finding the selected stream…" whatever
    the lookup came to. On the worksheet the lines of a lookup that came to nothing do not send the
    assessor to choose a stream again (`app/identify.ts` `lookupStatus`, `held`), as the Identify
    pane's do: there a new pick clears the site and every entry with nothing asked. They say what is
    not known, and Retry finds the stream again from the same point (`retry`).
  - What SFARI's Open left out is said once: the file Save then writes holds none of it, and opens
    with nothing more to say. A photo kept outside the file is the one thing said at each Open, since
    it stays in the file.
  - A report that cannot be drawn says so ("The report could not be shown."), and the next request is
    answered. Before, the first failure left every later request for the report unanswered until the
    page was loaded again. The cross-section tool says so too when it cannot open. And when the
    scenario workbook cannot be put together, the single calculator served in its place is named for
    what it is in a notice ("... holds Existing Conditions only, with no Summary"): one way there is a
    scenario named as one of the calculator's own sheets (Instructions, Sheet1, Global, REFI Multiple
    Score), which the scenario dialog does not refuse.
  - In EASI: a saved screening is shown as saved, each scenario scored again from the stored report
    with no new screening. The scoring method the file names for it is held against this EASI's.
    Another method, no method, or the same version from another package is said, with what is the
    file's (the screening's ratings and the score each gives) and what this EASI works out from them
    (the index and its sub-indices).
    Save then writes back what the file said, never this EASI's method for a screening it did not run,
    and the report's CSV, GeoJSON and PDF name whose method gave what (`identity.ts` `scoringMethodLine`).
    The Shiny EASI raises a twelve-second notice for another method, says nothing for the rest, and
    marks the file with its own method on Save.
  - Also said in EASI, of the screening: an index, sub-index or function score the file's own ratings
    do not give, and under this EASI's method any other total the file holds for the screening (its
    counts, its coverage); a rating that is not Good, Fair or Poor (its row is handed on unrated, with
    no score of its own, so the count and the function's card say what the index does); a rating or a
    score written beside the screening's own; an entry that is no row, a second row for a metric, a
    row for a metric the method does not have; an entry that is not text where EASI writes text
    (shown blank); a scoring record that cannot be read, or that gives another rating than the row's;
    and a row of one of this EASI's metrics that is named or filed otherwise than this EASI names and
    files it. The last holds under any method: the worksheet lists the functions by this EASI's names,
    and each outcome's coverage is counted by this EASI's functions, whoever rated the metrics. (What
    belongs to how a rating was reached, the method's title for the metric and its scale, is held under
    this EASI's method only.)
  - Every metric is counted. A metric with no row is given one with no rating, as a screening writes
    for a metric it could not rate. A row marked as left out of the count, or marked as only a
    scenario marks a row (rated by hand, from an observation, from the cross-section), is the
    screening's own row again: no screening on this page writes either. So the count, the coverage
    and the report never read as more complete than the ratings are, under any method.
  - What Open cannot hold to anything stays the file's: a rating, an evidence text, a row's criteria
    text or a cross-section record changed consistently in the file. Open shows a saved screening, it
    does not screen the site again. (A row's criteria text names the site's reference region, which
    the page knows only once a screening has read the regions, so it is not worked out again.)
  - And of each scenario, one entry at a time, the rest of the scenario kept: a rating changed by hand
    that is no rating, or is on a metric the screening lacks; an observation no EASI saves; a metric's
    cross-section record that cannot be used, or that a screening with no cross-section could not have
    (its rating stays as one changed by hand, and reads so); an entry this EASI does not have. Only
    when no single entry explains it does a whole part of a scenario go.
  - It is said once. Under this EASI's method the report Open hands the worksheet carries the roll-up
    its rows give, so the file Save then writes agrees with itself and opens with nothing more to say.
    A screening under another method keeps the file's own numbers and the file's own naming of its
    method, and that is said at each Open.
  - A screening that cannot be scored is refused, as before. So is one whose entries could not be
    checked, and one that cannot be shown: before Open changes anything, every scenario's cards, list,
    rail, report dialog (made by the function that shows it), Get Forms list, CSV and GeoJSON, the
    Compare dialog and the plot of every section that has its profile are made once on a worksheet
    that is not on the page (`worksheet.ts` `drawCheck`). The check changes nothing of what it is
    given and asks the page for nothing. Not made: the report's PDF, the desktop metrics PDF and the
    workbook, which are made when they are asked for. With the data host out of reach Open says the
    scoring method could not be read.
  - In DEEP: a file carries the whole assessment its values were scored against (its metrics and
    reference curves inlined), and the scores are worked out again from that copy on Open. The Shiny
    DEEP, and this app before 2026-12-24, took the file's word for which published version the copy
    is: a file with a curve changed opened under the published version's name and status and was
    scored on the changed curve, with nothing said. Now the copy is held to the library before
    anything is scored (`deepOpened.ts`, with `deepAssess.ts` `listedVersions`):
    - Its content digest is worked out in the page, as the library works it out (StreamCurves'
      `content_digest`: the canonical JSON of the metrics with their curves, and the region's code).
      `tests/deep-opened.test.ts` holds it to the recorded digest of every version in `apps/library`.
    - **Not opened**, with the reason in a dialog, "File not opened", that stays up: a copy whose
      content is not what the digest it states says; one that names a version whose published content
      is another (a curve or a unit changed and the digest worked out again, a function taken out,
      another version's content); one that names a version the library does not list while its
      content is a listed version's; one the file's own record (`toolData.provenance`) does not name,
      by assessment, version or digest; one that names itself in two ways (its version, its library
      block, its ref, two digests); and one DEEP cannot score (`bundleProblems`: the Shiny DEEP's
      checks of an uploaded bundle, a function listed twice, a curve set with no curve, and the kinds
      scoring reads). DEEP scores only an assessment whose content it can account for, so there is no
      opening such a file "as it is": its values can be read in the file itself.
    - **The file's record is what ties its values to an assessment.** Every file of the shared format
      has one (the tools write it on every Save), so a file of that format without one is not opened:
      with the record gone, another published version put in its place would score the values with
      nothing to say it is another. A file from before DEEP kept the record opens, and Open says once
      that it cannot tell.
    - **A file another program wrote out again** can hold every value unchanged and write whole numbers
      without their decimal point, which changes the digest's text and nothing else. Where the
      published copy of the version it names is at hand and the file's metrics, curves and region code
      are that copy's value for value, the published copy stands in for the file's, and that is said.
      With no copy at hand such a file is not opened.
    - **The library's status, as of today, is the one a published version shows**, whatever the file
      says: a Draft stays a Draft with its notice, a version since promoted reads as promoted. Where
      the file's copy differs from the published one outside its curves (its statement of its
      coverage, the metrics it does not score, its name), the published copy is shown and saved, and
      that is said. A file that names no version is shown as the published version its curves are.
      A version the library lists and no longer offers in DEEP still opens on its published curves,
      and that is said. Preliminary and Final are the library's words: a version it lists under
      another word (Retired, Revised, Under review) reads as a Draft, whatever the file calls it.
      With no published copy at hand (a version no longer offered, or a copy that could not be read)
      only the curves were held to the library, and Open says that the rest is the file's own.
    - **An assessment the library does not publish is the file's own.** It is scored on the curves the
      file holds, and it is shown as a Draft whatever status the file gives it, with the Draft's
      notice. Its own statement of its coverage is held to its metrics and to the exclusions it
      documents (one that does not match is dropped, and the count from the metrics shown). Said at
      each Open.
    - With the library out of reach (no connection and nothing kept from an earlier visit) the copy is
      still held to its own digest and to the file's record, and Open says it was not checked
      against the published one. It is shown as a Draft until it can be checked, for the same reason.
      A version read on an earlier visit is kept by the page, and is checked as usual.
    - Of each scenario's values, one entry at a time: a value that is no number is left blank and
      named (the page scored one at the far end of its curve), and a desktop value among them is
      computed again; a number written as text is read as the number; a curve set the metric does not
      have is dropped (the metric is scored on the set DEEP chooses for the reach, where the page
      scored it on another set than the report named); a metric marked not applicable by something
      that is neither true nor false is taken as applicable (the text "false" used to take a value
      out of the score); an entry for a metric the assessment does not hold, an entry that is no
      record, a note that is no text and photos that are no list are left out. A scenario whose
      values are no values is shown empty, and values with no assessment to score them against are
      left out, each said. A photo that is not saved in the file as an image is not shown, as in SFARI.
    - A file that cannot be shown whole is refused before the page changes: every scenario's function
      pages, list, rail, scenario bar, report dialog, CSV, GeoJSON, Get Forms list, the comparison and
      the file Save writes are made once on a worksheet that is not on the page (`worksheet.ts`
      `drawCheck`). Not made: the PDFs and the workbook, which say so themselves when they fail.
    - A desktop value its assessor emptied stays empty: Open computes the desktop values again for
      the metrics with no entry, and no longer fills one the assessor took out (`computeDone`).
    - A Draft's notice raised for a file being opened is not replaced by one of the page's own (a
      lookup of the assessments for the site that was on the page, landing late): Use the Draft
      would then take the page's Draft, and the file would never open (`throughDraftNotice`). Such a
      lookup ends when a later one starts, when a file goes on the page and on Clear.
    - Open waits on the worksheet's code and on the library. A file chosen after it, or Clear,
      meanwhile, ends it before it reaches the page (`openGen`). A choice of assessment still being
      read for the page as it was (Change, Use the Draft, a `?assessment=` link, the page's own Draft
      notice) does not land on a file opened meanwhile, where it emptied the file's values
      (`pageEpoch`, `dropDraftNotice`). `tests/deep-open-page.test.ts` runs these on the page's own
      code without a page.
    - A score so far (`deep/method.ts` `scoreSiteSoFar`, `isSoFar`, `conditionClaim`): the method rolls
      up the functions that have a score, whatever their number. An assessment that covers all 20
      functions and has values for 14 of them so gives an index, a condition claim and coverage "20 of
      20", in a new assessment while it is being entered and in an opened file alike, and the Shiny
      DEEP shows that as a finished index. Here the app's own score says how far the assessment is
      entered. While a function is still open, the rail's figure is labeled "Score so far", the report
      on the page names it so, and the condition claim in the report's CSV, GeoJSON, PDF and workbook
      ends in "score so far: 6 of 20 functions not yet scored". A function is open when it has no
      score and not every one of its metrics is marked not applicable at the site: one the assessor
      set aside so is neither scored nor open. A function counts as scored on any one of its metrics,
      as the method has it.
      - In the comparison of scenarios (`worksheet.ts` `deepComparison`) an open scenario's index and
        sub-indices read "so far". Between two scenarios that do not score the same functions, one of
        them open, no change of the index or of a sub-index is stated: the rail reads "not compared,
        other functions scored" and the table says why under it. Two scenarios open over the same
        functions are compared as before, which is how an alternative started from Existing
        Conditions is worked on. A scenario with nothing scored still reads "no ECI yet".
      - The arithmetic is untouched: the index, its bounds, the sub-indices and the coverage are what
        they were. Where no scenario has a function open, the page and the report's files are byte
        for byte what they were.
      - Left as they are: the numbers a program reads from the CSV and the GeoJSON; the rail of a
        version that covers fewer than 20 functions, which already read "Score so far" over its
        range; and the completed workbook's Summary, whose index and Change cells are formulas over
        the functions scored, as its own note says. The workbook's claim rows carry the words, and
        its Change cell still states a change where the page does not.
      - The reference PDFs, all of partly entered cases, are made from the Python's own score, which
        does not say how far it is entered, so they still match byte for byte.
        `tests/deep-so-far.test.ts`, `tests/deep-so-far-page.test.ts`.
    - `parity/deep_reopen_probe.py` drives a browser through all of it against a build: a site
      delineated, a complete, a partial and a Draft assessment entered and saved, and the files above
      opened.
  - **Open is all or nothing, in all three tools** (`app/tool.ts`). A saved site whose watershed or
    reach the map cannot draw or frame is refused before anything changes (`basin.ts` `drawable`
    makes the layers once, off the map). If putting a file on the page still stops part way (the line between a
    clicked reach and the reach it is scored at cannot be drawn, say), the page would hold some of the
    file and some of what was there before, and Save would write the two as one file: the page is
    cleared instead, and Open says so in its own words (`putOnPage`; what a library said goes to the
    console). A site that is not drawn stops Open the same way, where before the worksheet was
    restored with no site under it and the page said the file was loaded. SFARI has no check like
    EASI's and DEEP's `drawCheck`: a value of the wrong kind in one of its files can still stop a
    card or the report after Open.
  - `tests/easi-reopen.test.ts` runs Open, the worksheet's own Save and Open again under the real
    method, read from the library's own method files in this repository (`tests/easiMethod.ts`), so it
    needs no data layout. `parity/easi_reopen_probe.py` runs all of it in a browser: it screens a site,
    saves, writes the files no tool writes from the saved one, opens each, opens what Save then wrote,
    and records what the page said and whether a person could see it.
- **What a file holds is never markup** (`src/app/htm.ts`, `src/app/pyjson.ts`, 2026-12-24): the markup
  writer takes any plain object among a tag's arguments as its attributes, as htmltools does, and the
  tools pass a file's values as a tag's children. A file that held an object where a tool writes text
  could so put attributes, an event handler or a whole tag into the page, in all three tools (the
  Shiny tools, which build their pages by the same rule, were not looked at). Now an object read from
  a file (`pyjson.ts` `wasRead`) is never taken as attributes, an attribute is written only under a
  name that is one, a handler only from markup the code itself wrote (`HTML`), an address only when it
  is a place in or beside the page, a web or mail address, or content the page itself holds, and a
  style only when it loads nothing. A number among a tag's children is written as its text, and
  anything else that is no text is dropped, so a value of the wrong kind never stops a card.
  `tests/htm-safe.test.ts`.
  - The first rule is the one that counts for what is harmless by itself (a class, a title, a web
    address), so a copy of a scenario's entries made through JSON is marked as read again
    (`pyjson.ts` `asRead`).
  - Text that is markup to what draws it is written as text: the cross-section plot's source line
    (the plot reads a few tags, a link among them), and in the PDFs, where a paragraph's text is
    markup too, every text of a screening in EASI's, and the stream's name and a saved evidence text
    in SFARI's, and in DEEP's every text of the assessment a file carries, the stream's name and each
    value's source (`deep/reportpdf.ts`; the field worksheet and the metrics list wrote theirs as
    text already). `tests/deep-pdf.test.ts`.
  - A saved evidence record's source address is made a link, on the page or in a PDF, only when it is
    a web address (`shared/embedded.ts` `webAddress`). It can still be any web address, under any
    words the file gives: SFARI's Get Forms list shows such a link as the file has it.
- **Notices over the worksheet** (`page/css/shell/staf-shell.css`, 2026-12-24): Bootstrap puts the page's
  notifications at layer 1090 and the tools' styles put a worksheet at 1150, so a notice raised on the
  Assessment step was drawn under the worksheet and never seen ("Assessment loaded. Resuming.", a
  download that could not be made, the new-version notice with its Reload). The web app's shell
  stylesheet now puts the notifications at 1350, over the worksheet, the bar and an open dialog. A
  step's own progress notice (the desktop metrics being computed, the desktop evidence being pulled)
  stays out of sight while the shown tool's worksheet is open, as it was beneath it: the worksheet
  shows that progress itself. This copy is edited here, which `copy_page.py --check` reports (it then
  exits 1, and nothing gates on it) and never overwrites: the Shiny shell does not have the rules.
- **Photos outside the file** (`src/shared/embedded.ts`): the tools save a photo as image data inside
  the assessment file. A photo record with any other address (a web address, a path) is kept as saved
  and never given to an image tag, in SFARI's and DEEP's rows and reports, so opening a file asks no
  other computer for anything. SFARI's Open names such photos.
- **Site photos in the PDFs** (`src/shared/photos.ts`): a JPEG photo is drawn as its own bytes, and
  reportlab names it after the samples Pillow decodes. `src/files/pdf/jpeg.ts` decodes as Pillow's
  libjpeg-turbo does (its SIMD integer IDCT included), so the names are the Shiny PDF's.
  `parity/make_jpeg_fixtures.py` + `tests/jpeg.test.ts` hold it to Pillow on about 200 files: Pillow's and
  Edge's encoders, unusual sampling, damaged data. The SFARI and DEEP report goldens include JPEG photos.
- **Downloads in their own tab** (`src/files/download.ts`, `page/download-sw.js`): a click on a
  download link opens its tab, as the Shiny links do (`target="_blank"`), at `download/<token>/<name>`.
  A service worker scoped to `download/` answers that tab with the file the page made, sent as an
  attachment, so the browser saves it and closes the tab. On the USACE network, Menlo Security's
  isolated browsing (CBII) shows a workbook or PDF in place of the tab it came to. Saved from the app's
  own tab, that preview replaced the page and its work (2026-10-12). Without the worker (not yet
  registered, or not allowed), the click opens a blank tab and the file is saved from it.

## Speed

Tuned against the Hugging Face mirror itself (2026-10-12, `?trace=1` captures; the numbers are in the
notes): it answers a request in 0.15 to 0.2 s, a file's first request in 0.5 to 0.7 s (the look-up,
then the CDN's first read of the file), takes the requests a page asks for together one after another
(about 30 ms apart), and moves 17 MB/s from here. So the app makes few requests, and early.

- **Reads:** the data's index is `web-index.json.gz` (the manifest's paths and sizes, the bundle's
  regions, each parquet file's footer size; about 150 KB where the manifests are 1.7 MB), so a file's
  footer is read in one exact request. A file under 3 MB is read whole, in one request (`WHOLE` in
  `src/data/source.ts`; 256 KB where the browser rates the connection 3G or slower): a paged read of a
  small table took a footer, a page index and a request per column's page, about a second on Hugging
  Face, where the whole file takes a quarter of one. The stream lines are always read by page (a map
  view needs a few). Larger files carry a page index in the browser layout (`tools/staf-web-data`):
  `readWhere` and `readObjectsWhere` read only the pages a filter can match, `readColumns(..., pages)`
  and `readRows(..., pages)` the pages holding a few rows; the value tables of large regions are read by
  blocks of 256 rows (`src/engine/blocks.ts`). Slices asked for in one turn are read as one request where
  they sit within 32 KB. Every reader also works on files without a page index. The JSON and GeoJSON
  files are stored gzipped, and `bytesOf` unzips them; a visit reads a whole file once (`bytesOf` shares
  the read).
- **Kept between visits:** Hugging Face answers a large file with a `no-store` redirect to a signed
  address that changes every time, so the browser's HTTP cache can't serve a second visit.
  `src/data/cache.ts` keeps what the app read in Cache Storage under each file's content-hashed path
  (whole files, and ranges by their bytes), so a visit reads from the host only what no earlier visit
  read. A session's first idle moment drops what the index no longer names, then the oldest past 1 GB.
  `?cache=0` turns it off; the proof page never uses it.
- **Fewer look-ups:** Hugging Face counts each file's `/resolve/` request (3,000 a 5-minute window per IP
  address; reads at the signed CDN address it redirects to don't count). A first visit opens 26 to 29
  files. `src/data/signed.ts` keeps each redirect's address for its hour (a CloudFront policy with only
  an expiry, so it works from any network) in localStorage: a reload or a second tab within the hour
  reads those files without looking them up, and an address the CDN refuses is looked up again.
  `?cache=0` turns this off too.
- **Early:** when the pick is ready, the tool opens the files its Delineate and Assessment step will read
  (`src/app/warm.ts`: each tool's list, from its trace), so each file's slow first request happens
  while the user decides to delineate: a small file is read whole, a large one's footer. When the Basin
  step shows a delineation, EASI starts its screening's reads, SFARI its desktop evidence pull and DEEP
  (once its assessment is loaded) its desktop values; plotly.js loads when EASI's screening ends.
- **Together:** reads that don't depend on each other start together, and their results are still taken
  in order: the metric families (`computeAll`), a watershed's value tables (`watershedValues`), EASI's
  screening lookups (`prefetch`: only the cross-sections wait for the bankfull curve, NAS for the point's
  HUC12), each reach line's grid sections (`gridReachGeometry`), and the cross-section card's section
  details and stored profiles.
- **Measuring:** the steps record `staf:` performance measures (`src/app/perf.ts`). `parity/capture.py
  --perf` saves them with every request (`[--throttle MS,MBPS]` slows the network, but Chrome's throttle
  lets one request through at a time; `--visits 2` adds a second visit in the same browser profile), and
  `parity/perf.py <stem>` sums them by step and file. With `--query trace=1` the app logs each data
  request (file, bytes, when; `window.stafTrace()`), and `perf.py <stem> --step <step> --trace` lists
  a step's requests in order: the ones a step waits on in a row show. To time the build against the
  live mirror: `npm run build`, `npx vite preview --port 5181`, then `--url http://localhost:5181/staf/app`
  (a built page reads the mirror); against the local layout, add `--query data=http://localhost:5181/data/`.
  Over HTTP/2 locally: set `STAF_WEB_CERT` and `STAF_WEB_KEY` to a localhost certificate and key (the
  launch entry `staf-web-built-h2`, port 5182), and `STAF_WEB_DELAY_MS` to hold each `/data` answer back.

## Offline and updates

The owner's choice (2026-10-18): the app opens without the network, the places already opened keep
working, it can be installed with an icon, and a pushed build still reaches everyone.

- **The worker** (`sw/app-sw.js`, registered by `src/app/offline.ts` as `app-sw.js`, scope the app's
  folder; the download worker keeps `download/`). `scripts/after-build.mjs` writes it into `docs/app/`
  with the build's id (a hash of the worker and of every built file's name and bytes, so the same build
  gives the same worker) and its file list. It keeps a copy of the page and every file of the build, and
  the fonts the stylesheets ask Google for, as first read. Everything else goes to the network.
- **Data offline:** the page keeps what it reads (`src/data/cache.ts`) and the data's index too
  (`staf-index-1`). A visit without the network starts from the index the last visit read
  (`DataSource.offline`), and every read made before comes from the cache. Place search, the basemaps,
  3DEP pulls and anything not read before need the network.
- **Updates** (owner, 2026-10-19: "when the web app opens and a newer version is on the site, switch
  to it right away"): a page the copy opened asks for `app-sw.js` at once, past the HTTP cache
  (`updateViaCache: 'none'`; GitHub Pages lets a copy be up to 10 minutes old), and a page left open
  asks hourly. A pushed build takes over as soon as its copy is in (`skipWaiting`). A page with nothing
  unsaved then reloads into it straight away; a page with unsaved work (the unsaved-work guard's
  `beforeunload` says so) keeps running and shows "A new version of STAF is ready." with **Reload to
  update**. Such a page still reads its own files from the build before: the worker keeps the copy
  of the build it replaced (`staf-meta-1` records which) and drops older ones. Pages from builds
  before 2026-10-19 reload when the new build takes over, the guard asking first.
  **Checked 2026-10-19** with `vite preview`: the old live build switched itself to the new one on
  opening; a fresh page took a newer build without a notice; a page with a delineated basin kept it
  and showed the notice.
- **Installing:** `page/manifest.webmanifest` and the icons in `page/icons/` (drawn by
  `scripts/make_icons.py` from `favicon.svg`'s design) let Edge and Chrome install it as an app with its
  own window and icon. Offline and updates work the same there as in a tab.
- **Off:** the dev server never registers it, and `?cache=0` or `?sw=0` leaves it out. Registration
  waits 5 s after load, so the first reads have the network to themselves.
- **Checked 2026-10-18** with `vite preview` over the local layout (`?data=http://localhost:5181/data/`):
  after one Mink Brook screening the server was stopped, the page reloaded from the copy, and the same
  screening ran from the kept reads; a rebuilt worker was offered and taken with Reload to update.
- **Trap:** `vite preview` answers with `Vary: Origin`, and a module script's request carries an Origin
  header the copy's request had not, so the worker matches its copies with `ignoreVary`.
- **Taking it away:** push a build whose `app-sw.js` deletes the `staf-app-` caches and unregisters
  itself. Installed copies pick it up on their next online launch.

## Cross-sections

- `src/xs/grid.ts` reads a flowline's section numbers, details, stored median profile, and (release
  format 3) each section's exact position and profile checksum.
- `src/xs/sample.ts` pulls a section from USGS's 3DEP tiles on the grids the build read it on.
  - Tiles are read with geotiff.js through the checked range reads. `src/xs/lzw.ts` replaces
    geotiff.js 3.0.5's LZW decoder, which drops the 4,096th table entry, and throws on a block cut short.
  - Samples are projected with `src/xs/projExact.ts`, PROJ 9.5.1's own arithmetic. A browser's math
    functions still round differently from the Windows C runtime the build ran on, up to 1.1e-8 m. So
    `pullExact` tries the other rounding of any sample that close to a float32 rounding boundary until
    the profile's CRC-32 is the release's `z_crc`. A verified pull is the archive's profile bit for bit.
- `src/xs/codec.ts` decodes the archive codes, `src/xs/place.ts` places sections from the bundle's
  lines (for releases without stored positions), and `src/xs/crc32.ts` is zlib's CRC-32.

## The review page

A read-only page for looking at a saved SFARI file (`review.html`, `src/review/`). A reviewer opens it
from disk, picks an assessment file and sees what the file holds, with no way to change it. It is built
on its own and is not part of the website: `npm run build` leaves it out, and nothing in `docs/app/`
comes from it. Run record and evidence: `notes/2026-12-23_S1_SFARI_Review/` (local only).

- **One file:** `npm run build:review` writes `dist/review/review.html` (about 250 KB) with its script
  and stylesheet folded in. `vite.review.config.ts` refuses an output path under `docs`. The page names
  the commit and the digest of every source file it was built from.
- **The same reader and scoring:** it imports the SFARI reader, the scenarios, the scoring and the
  comparison (`src/session/`, `src/shared/scenarios.ts`, `src/tools/sfari/method.ts`, `compare.ts`) as
  they are, with SFARI's three method files. No map, no data layer, no engine, no package from npm.
  `tests/review.test.ts` lists the files the page may bring in and fails on any other.
- **What it tells a reviewer:**
  - a blank score, an entered zero and a score, told apart, with the rule that a blank counts as zero
    in the index;
  - each metric's saved evidence record, with its reason when it has no value, apart from what the
    method could look up;
  - the scenario the file was saved on and Existing Conditions, each with its own entries and photos;
  - whatever the reader left out or changed, found by the code Open uses for its own notice
    (`src/session/opened.ts`, `sfariOpened.ts`). A score SFARI could not have written holds that
    scenario's index.
- **Nothing leaves the page:** its content policy allows only the page's own script and stylesheet and
  the images embedded in the file. It makes no request, keeps nothing in the browser and has no control
  that writes.
- **Checks:** `tests/review.test.ts` holds its numbers to SFARI's Python scoring to the last digit
  (`parity/make_review_fixtures.py` writes the fictional files with SFARI's own Save writer).
  `parity/review_probe.py` opens the built file in headless Edge or Chrome (`--browser`) with the
  network cut, and records requests, storage, timings, the accessibility tree, contrast and screenshots.

## Working

```bash
npm install
npm run dev        # http://localhost:5180/proof.html?vpu=0710 ; serves /data from STAF_WEB_DATA
npm test           # Vitest; fixtures from parity/make_fixtures.py
npm run typecheck
npm run build      # into docs/app/ (the website section), then the Jekyll check
npm run build:review   # the review page, into dist/review/ (never docs/app/)
```

- `npm test` skips what needs the local layout (`STAF_WEB_DATA`) where that is not. EASI's scoring does
  not: without the layout, `tests/easiMethod.ts` reads the adopted method from the library's own files
  in this repository (still held to the app's pin), so EASI against its Python (`tests/easi.test.ts`,
  all but the prefetch from the bundle), its report PDFs byte for byte (`tests/easi-pdf.test.ts`) and
  Open under the real method (`tests/easi-reopen.test.ts`) run on any checkout.
- `proof.html` measures what a click costs and checks pulls against the stored medians:
  `?vpu=0108&pulls=20`, and `&data=https://huggingface.co/datasets/gtmenichino/staf-data/resolve/main/`
  to read from Hugging Face instead of the local layout.
- `index.html` is the app: `http://localhost:5180/?tool=easi|sfari|deep`.
- **Parity with the Shiny app** (until it is retired): with the Shiny STAF app running (port 8040) and `npm run dev`,
  `parity/capture.py --app shiny` and `--app static` screenshot each tool and its About and Help at
  1440x900 and save the markup; `parity/compare.py` reports the pixels and lines that differ and
  draws them in `parity/diff/` (all gitignored). On 2026-10-11 the three tools and their dialogs
  differed only in the attribution corner. `--view LAT,LON,ZOOM`, `--click LAT,LON` and `--delineate`
  capture a view, a pick and the Basin step; `--assess` the Assessment step, and `--actions
  parity/actions/<script>.js` then scripts a user's clicks and typing (its answer is saved beside the
  capture).
- `parity/make_delineate_fixtures.py` writes the Delineate reference (above).
- `parity/make_fixtures.py` writes the Python references the tests compare with.
- `parity/proj_fixtures.py` writes the large projection set for `tests/projExact.test.ts`
  (`PROJ_FIXTURES=<dir>`).
