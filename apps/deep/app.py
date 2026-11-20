"""DEEP: Detailed Evaluation of Ecosystem Processes (Shiny for Python, Core).

The detailed-tier STAF assessment tool, sibling to EASI (screening) and SFARI
(rapid). Workflow: zoom in until NHD stream vectors appear, click a stream to
snap a point, delineate the watershed + upstream reach, pick (or upload) a
detailed assessment definition, then enter each metric's measured value. Scores
are computed automatically from the assessment's reference curves and roll up to
Physical / Chemical / Biological outcome sub-indices and an Ecosystem Condition
Index.

Identify + Basin + the map/delineation engine are reused from SFARI/EASI. The
scoring rollup is DEEP's ``scoring`` (identical to SFARI's); the new front half
is curve-based (``deep.curves``) rather than Likert judgment.
"""
from __future__ import annotations

import copy
import html
import math
import json
import os
import tempfile
from pathlib import Path

os.environ.setdefault("HYRIVER_CACHE_NAME",
                      os.path.join(tempfile.gettempdir(), "deep_hyriver.sqlite"))
os.environ.setdefault("HYRIVER_CACHE_EXPIRE", str(7 * 24 * 3600))
# The STAF data bundle, fetched on demand from its staf-data-current release, answers where it
# covers and the USGS services elsewhere (the engine's own default stays "service" for StreamCurves
# and the national builder); STAF_DATA_SOURCE=service asks the services only.
os.environ.setdefault("STAF_DATA_SOURCE", "auto")

import anyio  # noqa: E402
from shiny import App, module, reactive, render, ui  # noqa: E402

from deep import (assessments, config, curves, delineation, measure,  # noqa: E402
                  pipeline, report, scoring, session)
from deep import viewport  # noqa: E402
from deep import comid_anchor, engine_prefill, hr_site, network_display  # noqa: E402
from deep import reportmap  # noqa: E402
from deep import calculator, describe, field_form, reference_support  # noqa: E402
from deep._vendor.staf_workbook import web as staf_web  # noqa: E402  (download-only controls)
from deep._vendor.staf_workbook import assessment_file  # noqa: E402  (Save and Open: one file in every tool)
from deep._vendor.staf_workbook.model.scenarios import BASELINE_ID, ScenarioSet  # noqa: E402
from deep import workbook as deep_book  # noqa: E402  (scenarios, summary, the scenario workbook)
from deep.datasources import flowlines  # noqa: E402
from deep.datasources.geocode import geocode_address  # noqa: E402
from deep.metrics import computed as _computed  # noqa: E402
from deep.pipeline import DEFAULT_REACH_FT  # noqa: E402

# The USGS NHDPlus HR service is slow at times: this app's requests to it
# follow the site engine's interactive policy (bounded attempts, a failing
# batch split in halves, an eight-minute deadline on a delineation's walk and
# catchments). Batch runs elsewhere keep the engine's patient default.
hr_site.use_interactive_policy()

try:
    from ipyleaflet import (CircleMarker, GeoJSON, LayerGroup, LayersControl, Map, Marker,  # noqa: F401
                        ScaleControl, TileLayer)
    from ipywidgets import Layout
    from shinywidgets import output_widget, reactive_read, render_widget
    _HAS_MAP = True
except Exception:  # pragma: no cover
    _HAS_MAP = False

WATERSHED_STYLE = {"color": "#caa700", "weight": 1, "fillColor": "#fdf24a", "fillOpacity": 0.40}
REACH_STYLE = {"color": "#d6453d", "weight": 4}
FLOWLINE_STYLE = {"color": "#1f6feb", "weight": 3, "opacity": 0.95}
# All streams use blue by default. The optional StreamCat coverage view uses
# the existing network_display split; presentation never changes the click rule.
HR_FLOWLINE_STYLE = {"color": "#22b8cf", "weight": 3, "opacity": 0.9}
# Translucent glow under the NHDPlus V2 reach whose COMID keys the StreamCat values.
SCORED_REACH_STYLE = {"color": "#1f6feb", "weight": 11, "opacity": 0.3}
# Dashed connector from a clicked HR-only stream to its nearest StreamCat reach.
ROUTE_STYLE = {"color": "#5b6472", "weight": 2, "dashArray": "6,5", "opacity": 0.9}
#: The assessment regions' colors by status (owner, 2026-10-08): Draft gray, Preliminary amber,
#: Final blue, outline over a light fill, from the one palette in deep/session.py (the files'
#: status bands use it too). www/coverage.js STATUS holds the same colors
#: (tests/test_region_status.py keeps them equal); hover and selection stay navy (#2f4b7c).
REGION_STATUS_STYLE = dict(
    (status, {"label": session.status_label(status), "color": line, "fillColor": fill})
    for status, (line, fill) in session.STATUS_COLORS.items())
#: The statuses the map's legend starts with turned off (owner, 2026-10-14): a Draft is for
#: research and regional assessment development only, so its regions show when the user turns
#: Draft on. www/coverage.js starts its ``off`` set the same way (tests keep the two equal).
REGIONS_OFF_AT_START = ("draft",)
#: About's list of the statuses, each with its line (deep/session.py STATUS_NOTES).
STATUS_ABOUT = "\n".join(
    f"- **{session.status_label(status)}** ({where} on the map): {session.status_note(status)}"
    for status, where in (("draft", "gray"), ("preliminary", "amber"), ("certified", "blue")))
#: The status badges, in the same three colors (styles.css .deep-badge-*).
_BADGE_CLASS = {"draft": "deep-badge-draft", "preliminary": "deep-badge-prelim",
                "certified": "deep-badge-cert"}
LAYER_STREAMS = "Streams"
LAYER_COVERAGE = "StreamCat coverage"
LAYER_SCORED = "StreamCat source reach"

# Below the assessment vectors (Leaflet's overlay pane is 400), above basemaps.
# Separate panes keep a stream refresh from covering the selected reach or pin.
STREAM_PANES = {
    "staf-source-glow": {"zIndex": 385, "pointerEvents": "none"},
    "staf-streams": {"zIndex": 390},
    "staf-source-route": {"zIndex": 395, "pointerEvents": "none"},
}


class _StreamMapLayers:
    """Persistent map presentation, independent of fetching and assessment state."""

    def __init__(self):
        self.coverage = False
        self.flow = GeoJSON(data=self.empty(), style=FLOWLINE_STYLE, pane="staf-streams")
        self.hrflow = GeoJSON(data=self.empty(), style=FLOWLINE_STYLE, pane="staf-streams")
        self.sources = LayerGroup()
        self.group = LayerGroup(layers=(self.hrflow, self.flow, self.sources),
                                name=LAYER_STREAMS)
        self._source_layers = {}

    @staticmethod
    def empty():
        return {"type": "FeatureCollection", "features": []}

    def set_data(self, covered, uncovered):
        self.hrflow.data = uncovered
        self.flow.data = covered

    def clear_streams(self):
        # Keep the group's identity and its native LayersControl checkbox state.
        self.set_data(self.empty(), self.empty())

    def set_coverage(self, enabled):
        self.coverage = bool(enabled)
        self.hrflow.style = HR_FLOWLINE_STYLE if self.coverage else FLOWLINE_STYLE
        self._sync_sources()

    def set_source(self, key, layer):
        layer.pane = "staf-source-glow" if key == "scored" else "staf-source-route"
        self._source_layers[key] = layer
        self._sync_sources()

    def remove_source(self, key):
        self._source_layers.pop(key, None)
        self._sync_sources()

    def _sync_sources(self):
        # Hidden source geometry stays cached and can be shown without another fetch.
        self.sources.layers = tuple(self._source_layers[key] for key in ("scored", "route")
                                    if key in self._source_layers) if self.coverage else ()


USGS_TOPO_URL = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSTopo/MapServer/tile/{z}/{y}/{x}"
# the orthoimagery alone: USGS retired USGSImageryTopo (its tiles answered "not found" on 2026-11-19)
USGS_IMAGERY_URL = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSImageryOnly/MapServer/tile/{z}/{y}/{x}"
USGS_HYDRO_URL = "https://basemap.nationalmap.gov/arcgis/rest/services/USGSHydroCached/MapServer/tile/{z}/{y}/{x}"
USGS_ATTR = "USGS The National Map"
FLOW_ZOOM = 14
SNAP_TOL_FT = 150.0
_MISS_TEXT = (f"No stream line within {int(SNAP_TOL_FT)} ft of the click. "
              "Zoom in and click a line.")
_STREAMS_DOWN_TEXT = ("The USGS stream service did not answer. "
                      "Click the stream again in a moment.")
# A view whose stream tiles did not all answer asks for the missing ones again
# after these pauses; after the last, nothing more is asked until the legend's
# Try again or an answer from the service (2026-09-30: retry, but never hammer).
STREAM_RETRY_DELAYS_S = (15.0, 30.0, 60.0)
# Engine failures that mean the USGS HR service did not answer (the engine's own
# reasons, unchanged in its record) and the plain words the assessor reads.
_HR_FAILURE_REASONS = ("upstream tree query failed", "catchment query failed",
                       "anchor reach geometry unavailable", "no HR flowline near the point")
_HR_FAILURE_TEXT = "the USGS stream service did not answer in time"
# The legend's Try again button: a clockwise arrow drawn here (the app ships
# no icon font), colored by the button's text color.
_RETRY_ICON = ui.HTML(
    '<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true" focusable="false">'
    '<path d="M12.33 5.5A5 5 0 1 1 8 3" fill="none" stroke="currentColor" '
    'stroke-width="1.6" stroke-linecap="round"/>'
    '<path d="M7.6 1.2 10.4 3 7.6 4.8z" fill="currentColor"/></svg>')


def _fmt_km2(value) -> str:
    """``12.35 km²`` from a number, ``unknown`` from None or junk (the HR
    drainage area arrives with eight decimals)."""
    try:
        return f"{float(value):,.2f} km²"
    except (TypeError, ValueError):
        return "unknown"


def _fmt_ft(value) -> str:
    try:
        return f"{float(value):,.0f} ft"
    except (TypeError, ValueError):
        return "unknown"


POINT_STYLE = {"radius": 7, "color": "#1f3b73", "fill_color": "#4c8ef5",
               "fill_opacity": 0.95, "weight": 2}


def _point_marker(lat: float, lon: float):
    """The selected point as a small circle, so the reach's downstream end
    stays visible under it (the tall pin and its shadow covered it, 2026-09-04)."""
    return CircleMarker(location=(lat, lon), name="Selected point", **POINT_STYLE)


def _watershed_engine_text(d_all: dict, es: dict, running: bool) -> str:
    """Describe the engine that delineated a stored watershed."""
    es = es or {}
    d_all = d_all or {}
    rec = d_all.get("siteEngine") or es.get("record") or {}
    ver = rec.get("engineVersion")
    basis = d_all.get("watershedBasis")
    if basis == "site-engine":
        return f"STAF site engine v{ver}" if ver else "STAF site engine"
    if running or es.get("status") == "running":
        return "STAF site engine (calculating)"
    if basis == "nhdplus-v2-basin-of-surrogate":
        return "StreamCat lookup engine (nearest StreamCat reach basin)"
    if es.get("status") == "ok":
        # a session from before 2026-09-07: the V2 basin was drawn and the
        # engine ran beside it
        return "StreamCat lookup engine (NHDPlus V2 basin), HR reach watershed computed"
    return "StreamCat lookup engine (NHDPlus V2 basin)"


# The Identify busy row while the StreamCat reach resolves in the background
# (2026-09-07); the engine's progress line replaces it once Delineate runs.
_FINDING_REACH_TEXT = "Finding the StreamCat reach…"

# Four steps, the same shape EASI and SFARI use. Nothing sits between delineating and
# measuring: the assessment follows from the point, so Basin resolves it and reports it
# rather than asking for it.
STEP_IDENTIFY, STEP_BASIN, STEP_MEASURE, STEP_REPORT = \
    "identify", "basin", "measure", "report"
STEP_LABELS = [(STEP_IDENTIFY, "Identify"), (STEP_BASIN, "Basin"),
               (STEP_MEASURE, "Assessment"), (STEP_REPORT, "Report")]

CATEGORY_ORDER = list(config.CATEGORY_ORDER)
_FNF_SHORT = {"Functioning": "F", "Functioning-at-Risk": "AR", "Non-Functioning": "NF"}

# Detailed metricIds DEEP can desktop-compute (Phase 3).
_COMPUTED_IDS = _computed.computable_ids()


# --------------------------------------------------------------------------- #
# Small view helpers
# --------------------------------------------------------------------------- #
def _bar(label, value, color, *, vmax=1.0, fmt="{:.2f}", indent=False):
    # A None value is an absence, not a zero: draw an empty track and no number,
    # because a 0-width red bar reads as the worst possible score.
    pct = 0.0 if value is None else (max(0.0, min(100.0, (value / vmax) * 100)) if vmax else 0.0)
    cls = "easi-bar-row indent" if indent else "easi-bar-row"
    return ui.div(ui.div(label, class_="easi-bar-label"),
                  ui.div(ui.div(class_="easi-bar-fill", style=f"width:{pct:.0f}%;background:{color};"),
                         class_="easi-bar-track"),
                  ui.div("" if value is None else fmt.format(value), class_="easi-bar-val"),
                  class_=cls)


def _outcome_bar(label, value, *, indent=False):
    """One outcome sub-index, or a marked absence.

    An outcome with no direct contributor is unmeasured, not low. It used to
    compute as 0.0 and render red, indistinguishable from a genuinely degraded
    outcome.
    """
    if value is None:
        return _bar(f"{label} (not assessed)", None, "#eef1f6", indent=indent)
    return _bar(label, value, scoring.index_band_color(value), indent=indent)


#: the Add a scenario dialog's line under Start from (staf_web.add_dialog)
_ADD_HINT = ("A copy brings its values and notes; photos stay with the original. "
             "Blank keeps only the desktop values.")


def _without_photos(measured):
    """A scenario's measured values without photos: an alternative is a plan, not a site visit."""
    out = copy.deepcopy(measured or {})
    for rec in out.values():
        if isinstance(rec, dict):
            rec.pop("photos", None)
    return out


def _own_entries(measured):
    """The assessor's own entries (desktop values the app fills in by itself do not count)."""
    return dict((mid, v) for mid, v in (measured or {}).items()
                if isinstance(v, dict) and (v.get("origin") == "field" or v.get("na") or v.get("note")
                                            or v.get("photos") or v.get("stratumAuto") is False))


def _index_claim_block(sc):
    """The Ecosystem Condition Index line, restricted to what the assessment supports.

    A complete assessment shows the value and its band. A partial one shows the
    interval the unassessed functions leave open, drawn as a span on the track, and
    names a band only when that interval stays inside one.
    """
    eci = sc.get("ecosystemConditionIndex")
    if eci is not None:
        return _bar("Ecosystem Condition Index", eci, scoring.index_band_color(eci))
    span = sc.get("ecosystemConditionIndexBounds") or [0.0, 1.0]
    low, high = float(span[0]), float(span[1])
    band = scoring.index_band_for_bounds(low, high)
    fill = scoring.index_band_color(low) if band else "#cfd6e2"
    return ui.TagList(
        ui.div(ui.div("Ecosystem Condition Index", class_="easi-bar-label"),
               ui.div(ui.div(class_="easi-bar-fill",
                             style=f"margin-left:{low * 100:.0f}%;"
                                   f"width:{max(1.0, (high - low) * 100):.0f}%;"
                                   f"background:{fill};"),
                      class_="easi-bar-track"),
               ui.div(f"{low:.2f} to {high:.2f}", class_="easi-bar-val"),
               class_="easi-bar-row"),
        ui.div(scoring.index_claim(sc),
               style="font-size:11px;color:#8a93a3;font-style:italic;margin-top:2px;"))


def _chip(text, color):
    return ui.span(text, class_="easi-chip", style=f"background:{color};")


def _info(text: str = None, *, html_tip: str = None):
    """A small circled-'i'; the custom tooltip (www/tooltip.js) shows the tip on hover
    or keyboard focus. Pass ``html_tip`` for a rich card (data-tip-html) or ``text``
    for a plain tooltip."""
    attrs = {"onclick": "event.preventDefault();event.stopPropagation();", "tabindex": "0"}
    if html_tip:
        attrs["data-tip-html"] = html_tip
    elif text and text.strip():
        attrs["data-tip"] = text.strip()
    else:
        return None
    return ui.span("i", attrs, class_="easi-info")


def _fmt_num(v):
    """Compact number format for axis/table cells: 35.0 -> '35', 1.250 -> '1.25'."""
    try:
        f = float(v)
    except (TypeError, ValueError):
        return str(v)
    if f == int(f):
        return str(int(f))
    return f"{f:.2f}".rstrip("0").rstrip(".")


# Index score bands (mirror deep.config.INDEX_BANDS): (lo, hi, color) over the 0-1 index.
_INDEX_BAND_SHADE = [(0.0, 0.39, "#f5b5b5"), (0.39, 0.69, "#f5e7a6"), (0.69, 1.0, "#c8d9f2")]


def _curve_svg(points, value=None, xlabel="", w=320, h=200):
    """Labeled reference-curve plot (measured value -> index 0-1) with a site marker.

    The larger, axis-labeled replacement for the old sparkline. Score bands are
    shaded; x ticks sit on the curve breakpoints; the y axis is the 0-1 index.
    Plot geometry is emitted as ``data-*`` attributes so ``www/measure.js`` can
    reposition the marker client-side (``fn_panel`` isolates ``measured_values``,
    so the server does not re-render per keystroke)."""
    pts = sorted(({"x": float(p["x"]), "y": float(p["y"])} for p in points
                  if p.get("x") is not None and p.get("y") is not None), key=lambda p: p["x"])
    if not pts:
        return ""
    xs = [p["x"] for p in pts]
    xmin, xmax = min(xs), max(xs)
    dx = (xmax - xmin) or 1.0
    ml, mr, mt, mb = 46, 12, 12, 42          # margins: left / right / top / bottom
    x0, x1 = ml, w - mr                        # plot box x range (pixels)
    y1, y0 = h - mb, mt                        # y1 = bottom (index 0), y0 = top (index 1)

    def sx(x):
        return x0 + (x - xmin) / dx * (x1 - x0)

    def sy(yv):
        return y1 - max(0.0, min(1.0, yv)) * (y1 - y0)

    P = [f'<svg viewBox="0 0 {w} {h}" xmlns="http://www.w3.org/2000/svg" class="deep-curve" '
         f'preserveAspectRatio="xMidYMid meet" style="width:100%;max-width:{w}px;height:auto;" '
         f'data-x0="{x0:.1f}" data-x1="{x1:.1f}" data-y0="{y0:.1f}" data-y1="{y1:.1f}" '
         f'data-xmin="{xmin:g}" data-xmax="{xmax:g}">']

    # score-band shading
    for lo, hi, col in _INDEX_BAND_SHADE:
        yt, yb = sy(hi), sy(lo)
        P.append(f'<rect x="{x0:.1f}" y="{yt:.1f}" width="{x1 - x0:.1f}" height="{yb - yt:.1f}" '
                 f'fill="{col}" fill-opacity="0.4"/>')

    # y axis + gridlines/labels at 0, 0.3, 0.7, 1.0
    P.append(f'<line x1="{x0:.1f}" y1="{y0:.1f}" x2="{x0:.1f}" y2="{y1:.1f}" stroke="#b7c0cf" stroke-width="1"/>')
    for yy in (0.0, 0.3, 0.7, 1.0):
        yp = sy(yy)
        P.append(f'<line x1="{x0:.1f}" y1="{yp:.1f}" x2="{x1:.1f}" y2="{yp:.1f}" '
                 f'stroke="#ffffff" stroke-opacity="0.75" stroke-width="1"/>')
        P.append(f'<text x="{x0 - 6:.1f}" y="{yp + 3:.1f}" text-anchor="end" '
                 f'class="deep-curve-tick">{yy:.1f}</text>')

    # x axis + ticks/labels on the curve breakpoints (endpoints only if crowded)
    P.append(f'<line x1="{x0:.1f}" y1="{y1:.1f}" x2="{x1:.1f}" y2="{y1:.1f}" stroke="#b7c0cf" stroke-width="1"/>')
    tick_xs, seen_tx = ([xmin, xmax] if len(set(xs)) > 6 else xs), set()
    for xv in tick_xs:
        if xv in seen_tx:
            continue
        seen_tx.add(xv)
        xp = sx(xv)
        P.append(f'<line x1="{xp:.1f}" y1="{y1:.1f}" x2="{xp:.1f}" y2="{y1 + 4:.1f}" '
                 f'stroke="#b7c0cf" stroke-width="1"/>')
        P.append(f'<text x="{xp:.1f}" y="{y1 + 15:.1f}" text-anchor="middle" '
                 f'class="deep-curve-tick">{_fmt_num(xv)}</text>')

    # axis titles
    if xlabel:
        P.append(f'<text x="{(x0 + x1) / 2:.1f}" y="{h - 6:.1f}" text-anchor="middle" '
                 f'class="deep-curve-axis">{html.escape(xlabel)}</text>')
    P.append(f'<text transform="translate(13,{(y0 + y1) / 2:.1f}) rotate(-90)" text-anchor="middle" '
             f'class="deep-curve-axis">Index (0–1)</text>')

    # reference curve
    line = " ".join(f"{sx(p['x']):.1f},{sy(p['y']):.1f}" for p in pts)
    P.append(f'<polyline points="{line}" fill="none" stroke="#2f4b7c" stroke-width="2"/>')

    # site marker (always emitted; hidden until a value exists so measure.js can position it live)
    if value is not None:
        vx = min(max(float(value), xmin), xmax)
        iy = curves.interp_curve(pts, vx) or 0.0
        mxp, myp, hid = sx(vx), sy(iy), ""
    else:
        mxp, myp, hid = x0, y1, ' visibility="hidden"'
    P.append(f'<line class="deep-mk-v" x1="{mxp:.1f}" y1="{y1:.1f}" x2="{mxp:.1f}" y2="{myp:.1f}" '
             f'stroke="#d6453d" stroke-width="1.3" stroke-dasharray="3 2"{hid}/>')
    P.append(f'<line class="deep-mk-h" x1="{x0:.1f}" y1="{myp:.1f}" x2="{mxp:.1f}" y2="{myp:.1f}" '
             f'stroke="#d6453d" stroke-width="1" stroke-dasharray="3 2" stroke-opacity="0.6"{hid}/>')
    P.append(f'<circle class="deep-mk-dot" cx="{mxp:.1f}" cy="{myp:.1f}" r="4" fill="#d6453d"{hid}/>')
    P.append("</svg>")
    return "".join(P)


def _fmt_bound(v) -> str:
    """A curve bound for the warning line: four decimals at most, trailing zeros
    dropped, so the server's text matches the one www/measure.js writes live."""
    s = f"{round(float(v), 4):.4f}".rstrip("0").rstrip(".")
    return "0" if s in ("", "-0") else s


def _card_warning(m, rc) -> tuple[str, str, bool]:
    """The one warning a metric row can show, as ``(short, full, reference_only)``.

    Only the two that change what the assessor does reach the page: a desktop value
    the pairing rule keeps out of the score, and a value outside the curve's range.
    The full advisory rides along as the line's tooltip. The thin-sample and
    outside-the-reference-pool advisories stay in the report's Scoring advisory
    column (2026-10-04)."""
    rc = rc or {}
    mid = m.get("metricId")
    if rc.get("na") or rc.get("value") in (None, ""):
        return "", "", False
    try:
        x = float(rc["value"])
    except (TypeError, ValueError):
        return "", "", False
    mv = measure.measured_from_state({mid: rc}).get(mid)
    pairing = curves.engine_pairing_advisory(mv, m)
    if pairing:
        return "Not scored: shown for reference only.", pairing, True
    if reference_support.is_fixed(m):
        return "", "", False        # fixed criteria end where the index reaches zero
    pts = curves.active_points(m, rc.get("stratum"))
    full = curves.domain_warning(pts, x)
    if not full:
        return "", "", False
    xs = sorted(float(p["x"]) for p in pts if p.get("x") is not None and p.get("y") is not None)
    return (f"Outside the curve's range ({_fmt_bound(xs[0])} to {_fmt_bound(xs[-1])}); "
            "scored at the nearest end.", full, False)


def _metric_row(m, rc, *, midx=None, stratum_note: str = ""):
    """One metric of a function page, in the row EASI, SFARI and DEEP share (owner, 2026-10-04;
    ``staf/metric-rows.css``): the name with its (i) on how to measure it, a line saying what the
    value is and which way is better, the Desktop tag and the curve set, then the row's buttons
    (Scoring, Note, Photo, N/A), always visible. The value box and the index sit in the right
    column; the warning shows under the evidence when there is one; the curve, the note and the
    photos open under the row. Where a curve comes from is in the report."""
    mid = m["metricId"]
    rc = rc or {}
    name = m.get("metricName", mid)
    val = rc.get("value")
    na = bool(rc.get("na", False))
    note = rc.get("note", "") or ""
    has_note = bool(note.strip())
    photos = rc.get("photos") or []
    has_val = not na and val not in (None, "")
    strata = curves.curve_strata(m)
    cur_stratum = rc.get("stratum") or m.get("activeStratum") or (strata[0] if strata else None)
    points = curves.active_points(m, cur_stratum)
    units = field_form.units_of(m)
    desc = describe.describe(m, cur_stratum)
    short, full, ref_only = _card_warning(m, rc)
    if na:
        idx_txt, idx_col = "N/A", "#eef1f6"
    elif midx is None:
        idx_txt, idx_col = "—", "#eef1f6"
    else:
        idx_txt = f"{midx:.2f} · {scoring.index_band_label(midx)}"
        idx_col = scoring.index_band_color(midx)

    ev = []
    if has_val and rc.get("origin") == "desktop":
        ev.append(ui.span("Desktop", {"title": "Filled in from desktop data. Type a value "
                                                "to replace it."},
                          class_="staf-ev-tag deep-desktop-tag"))
    if len(strata) > 1:
        auto = bool(rc.get("stratumAuto"))
        ev.append(ui.tags.label(
            ui.span("Curve set", class_="deep-stratum-label"),
            ui.tags.select(
                {"data-mid-stratum": mid, "aria-label": f"Curve set: {name}",
                 **({"title": stratum_note} if stratum_note else {})},
                *[ui.tags.option(
                    reference_support.stratum_label(s, m)
                    + (" (auto)" if auto and s == cur_stratum else ""),
                    {"value": s, **({"selected": "selected"} if s == cur_stratum else {})})
                  for s in strata],
                class_="deep-stratum-select"),
            class_="deep-stratum"))

    na_box = ui.tags.input({"type": "checkbox", "data-mid-na": mid,
                            **({"checked": "checked"} if na else {})}, class_="deep-na")
    actions = staf_web.metric_actions(
        (staf_web.metric_action("scoring", "Scoring", title="Show the reference curve")
         if points else None),
        staf_web.metric_action("note", "Note", on=has_note, has=has_note, title="Add a note"),
        staf_web.metric_action("photo", "Photo", on=bool(photos), count=len(photos),
                               title="Add a photo"),
        staf_web.metric_check("N/A", na_box, on=na, title="Not applicable at this site",
                              extra_class="deep-na-toggle"))
    value_box = ui.div(
        ui.tags.input({"type": "number", "step": "any", "inputmode": "decimal",
                       "value": "" if val in (None, "") else str(val),
                       "data-mid": mid, "placeholder": "Value",
                       "aria-label": name + (f" ({units})" if units else ""),
                       **({"disabled": "disabled"} if na else {})},
                      class_="deep-metric-input"),
        (ui.span(units, class_="deep-unit") if units else None),
        class_="deep-value-box")
    photos_row = ui.div(
        *[ui.span(
            ui.tags.img({"src": p.get("uri", "")}, class_="sfari-thumb"),
            ui.tags.button("×", {"data-mid": mid, "data-id": p.get("id"), "type": "button"},
                           class_="sfari-photo-rm"),
            {"data-mid": mid, "data-id": p.get("id")}, class_="sfari-thumb-wrap")
          for p in photos],
        ui.tags.label(staf_web.metric_icon("photo"), "Add photo",
                      ui.tags.input({"type": "file", "accept": "image/*",
                                     "capture": "environment", "data-mid": mid},
                                    class_="sfari-photo"),
                      class_="sfari-photo-btn"),
        {"data-mid": mid}, class_="sfari-photos")
    attrs = {"data-metric": mid, "data-points": json.dumps(points)}
    if reference_support.is_fixed(m):
        attrs["data-fixed"] = "1"
    if ref_only:
        attrs["data-ref-only"] = "1"
    row_cls = ("staf-metric deep-metric" + (" show-note" if has_note else "")
               + (" show-photo" if photos else ""))
    return ui.div(
        ui.div(
            ui.div(ui.span(name, class_="staf-metric-name"), _info(html_tip=_metric_tip_html(m)),
                   class_="staf-metric-head"),
            (ui.div(desc, class_="staf-metric-desc") if desc else None),
            (ui.div(*ev, class_="staf-metric-ev deep-metric-sub") if ev else None),
            ui.div(short, {"data-mid-warn": mid, "role": "status",
                           **({"title": full} if full else {}),
                           **({} if short else {"hidden": "hidden"})},
                   class_="staf-metric-warn deep-domain-warn"),
            actions,
            class_="staf-metric-main"),
        ui.div(value_box,
               ui.span(idx_txt, {"data-mid-idx": mid}, class_="deep-metric-index",
                       style=f"background:{idx_col};"),
               class_="staf-metric-input"),
        (ui.div(ui.div(ui.HTML(_curve_svg(points, float(val) if has_val else None,
                                          m.get("xLabel", ""))), class_="deep-plot-wrap"),
                {"data-panel": "scoring"}, class_="staf-metric-panel")
         if points else None),
        ui.div(ui.tags.textarea(note, {"data-mid-note": mid, "placeholder": "Note (optional)",
                                       "aria-label": f"Note: {name}"},
                                class_="staf-metric-note"),
               {"data-panel": "note"}, class_="staf-metric-panel"),
        ui.div(photos_row, {"data-panel": "photo"}, class_="staf-metric-panel"),
        attrs, class_=row_cls)


def _is_entered(rc) -> bool:
    """A metric counts as entered once it holds a value or is marked N/A."""
    rc = rc or {}
    return bool(rc.get("na")) or rc.get("value") not in (None, "")


def _function_band_label(score: float) -> str:
    """The written-out band of a 0-15 function score (the short F/AR/F stays in the
    report), on the score's own breaks, so it matches what www/measure.js writes."""
    for (threshold, _col), label in zip(config.FUNCTION_SCORE_BANDS, config.INDEX_BAND_LABELS):
        if score <= threshold:
            return label
    return config.INDEX_BAND_LABELS[-1]


def _fn_head(eyebrow: str, name: str, pill=None):
    """A function page's heading, SFARI's: the position and discipline over the name."""
    return ui.div(
        (ui.div(eyebrow, class_="sfari-fn-eyebrow") if eyebrow else None),
        ui.div(ui.span(name), pill, class_="sfari-fn-name"),
        class_="sfari-fn-head")


def _sec_lbl(entered: int, total: int):
    return ui.div(ui.span("1", class_="sfari-step-num"),
                  ui.span("Metrics", class_="sfari-sec-title"),
                  ui.span(f"{entered} of {total} entered", class_="sfari-sec-count"),
                  class_="sfari-sec-lbl")


_FSCORE_TIP = (
    '<div class="easi-tip-sec">Computed automatically: the mean of the metric indices '
    'above times 15.</div>'
    '<div class="easi-tip-sec"><span class="easi-tip-lbl">Condition bands</span>'
    '<div class="easi-tip-crit"><span class="easi-tip-dot poor"></span>'
    '<span><b>0 to 5:</b> Non-Functioning</span></div>'
    '<div class="easi-tip-crit"><span class="easi-tip-dot fair"></span>'
    '<span><b>6 to 10:</b> Functioning-at-Risk</span></div>'
    '<div class="easi-tip-crit"><span class="easi-tip-dot good"></span>'
    '<span><b>11 to 15:</b> Functioning</span></div></div>')


def _scorecard(fid: str, score):
    """The function's conclusion, after its metrics: the function statement (as on EASI's and
    SFARI's score card), a read-only banded gauge (DEEP computes the score), the number and the
    written-out band."""
    if score is not None:
        band_lbl = _function_band_label(score)
        band_col = scoring.function_score_band_color(score)
    else:
        band_lbl, band_col = "Not scored yet", "#e7ebf1"
    knob_style = "" if score is None else f"left:{score / 15 * 100:.1f}%;"
    statement = (config.functions_by_id().get(fid) or {}).get("function_statement", "")
    return ui.div(
        ui.div(ui.span("2", class_="sfari-step-num"),
               ui.span("Function score", class_="deep-fscore-lbl"),
               _info(html_tip=_FSCORE_TIP), class_="deep-fscore-head"),
        (ui.p(statement, class_="sfari-fn-statement") if statement else None),
        ui.div(
            ui.div(ui.div({"style": knob_style}, class_="deep-fscore-knob"),
                   class_="deep-fscore-track"),
            ui.span("–" if score is None else f"{score:.1f}", class_="deep-fscore-num"),
            ui.span(band_lbl, class_="deep-fscore-band", style=f"background:{band_col};"),
            class_="deep-fscore-row"),
        {"data-fn": fid}, class_="deep-scorecard" + ("" if score is not None else " unset"))


def _fn_footer(idx: int, n: int, counts=None):
    """The sticky Previous / status / Next bar. ``counts`` is ``(entered, total)``;
    a page with nothing to enter (an unassessed function) shows no count."""
    prev_attrs = {"data-nav": "-1", "type": "button"}
    if idx == 0:
        prev_attrs["disabled"] = "disabled"
    status = (ui.span(f"{counts[0]}/{counts[1]} entered", class_="sfari-foot-rated")
              if counts else None)
    return ui.div(ui.div(
        ui.div(ui.tags.button("‹ Previous", prev_attrs, class_="sfari-btn"),
               class_="sfari-foot-left"),
        ui.div(status, class_="sfari-foot-status"),
        ui.tags.button("Next function ›" if idx < n - 1 else "Done",
                       {"data-nav": "1", "type": "button"}, class_="sfari-btn primary"),
        class_="sfari-nav-actions"), class_="sfari-fn-footer")


_TIER_LABELS = {
    "minimally_disturbed": "Minimally disturbed",
    "least_disturbed": "Least disturbed",
    "best_available": "Best available (fallback)",
}


def _tier_label(tier) -> str:
    """Human label for a bundle's reference tier; '' when the version predates the stamp."""
    if not tier:
        return ""
    return _TIER_LABELS.get(str(tier), str(tier).replace("_", " "))


def _entry_lifecycle(entry) -> str:
    """The status of a covering entry's default version."""
    ref = entry.get("defaultRef")
    return session.lifecycle_status({"lifecycle": (entry.get("lifecycleByRef") or {}).get(ref)})


def _ref_to_adopt(current_ref, covering, *, drafts: bool = False):
    """The ref Basin should adopt on its own, or None to leave the choice alone.

    Adopting reloads the assessment, which clears every measured value, so this has to
    be one-shot: once a ref is set (automatically, by hand, by a ?assessment= link, or
    by a restored session) it stands until the user picks another. ``covering`` comes
    Final first, then Preliminary, then Draft (``assessments.covering_refs``). A Draft is
    adopted on its own only while ``drafts`` (Draft is on in the map's legend, owner
    2026-10-14), and then only after its notice; otherwise Basin offers it.
    """
    if current_ref or not covering:
        return None
    for entry in covering:
        if not entry.get("defaultRef"):
            continue
        if not drafts and _entry_lifecycle(entry) == "draft":
            continue
        return entry["defaultRef"]
    return None


def _with_current_lifecycle(state: dict) -> dict:
    """An opened file's assessment, with the status the library gives that version today.

    A file keeps the status its assessment had when it was saved. When the library holds the
    same version with the same content, today's status is the one to show and print (a version
    saved as a Draft may be Preliminary now), and the one its calculator states."""
    raw = (state or {}).get("assessment") or {}
    ref = _session_ref(state or {}, raw)
    if not raw or not ref:
        return state
    try:
        rec = config.load_ref(ref)
    except Exception:  # noqa: BLE001 - the file's own status stands
        return state
    if not rec or session.bundle_digest(rec) != session.bundle_digest(raw):
        return state
    life = session.lifecycle_status(rec)
    if life == session.lifecycle_status(raw):
        return state
    return {**state, "assessment": {**raw, "lifecycle": life}}


def _session_ref(state: dict, raw: dict):
    """The "id@vN" a restored session was scored against, or None if it cannot be named.

    v2 sessions record assessmentId and version in their provenance block; the embedded
    bundle carries both as a fallback for a migrated v1 file.
    """
    prov = (state or {}).get("provenance") or {}
    aid = prov.get("assessmentId") or (raw or {}).get("assessmentId") or ""
    ver = prov.get("version") or ((raw or {}).get("library") or {}).get("version")
    if not aid:
        return None
    return f"{aid}@v{ver}" if ver else aid


def _assessment_facts(la, ref) -> dict:
    """The facts the Basin pane states about the assessment it resolved."""
    cov = assessments.coverage_of(la)
    # Distinct metrics, not (function, metric) pairs: a metric serving three functions is
    # one field measurement, and the summed count read as three metrics that do not exist.
    nmet = len({m.get("metricId") for fn in la.metrics_by_function
                for m in fn.get("metrics", [])})
    cov_note = ("" if cov["covered"] >= cov["total"]
                else f" ({cov['excluded']} documented)" if cov["declared"]
                else " (not declared)")
    lib = la.raw.get("library") or {}
    region = la.raw.get("region") or lib.get("region") or {}
    return {
        "name": la.assessment_name,
        "region": region.get("name") or "",
        "lifecycle": session.lifecycle_status(la.raw),
        "version": lib.get("version"),
        "ref": ref or "",
        "counts": f"{nmet} metrics · {cov['covered']} of {cov['total']} functions{cov_note}",
        "tier": _tier_label(la.raw.get("referenceTier")),
        "best_available": str(la.raw.get("referenceTier")) == "best_available",
    }


def _badge_class(lifecycle) -> str:
    """The status badge's class: Draft gray, Preliminary amber, Final blue (the map's colors);
    a status DEEP does not run reads as preliminary, as ``session.lifecycle_status`` reads it."""
    return _BADGE_CLASS[session.lifecycle_status({"lifecycle": lifecycle})]


def _status_pill(lifecycle, *, cls: str = ""):
    """The status pill (owner, 2026-10-14): DRAFT, PRELIMINARY or FINAL in the status's color
    (styles.css .deep-badge-*, uppercase), its line of meaning on hover."""
    life = session.lifecycle_status({"lifecycle": lifecycle})
    return ui.span(session.status_label(life),
                   class_=f"deep-card-badge {_badge_class(life)}" + (f" {cls}" if cls else ""),
                   title=session.status_note(life))


def _version_of(raw):
    """The version a bundle is: its library block's, else the stamped top-level one."""
    raw = raw or {}
    lib = raw.get("library") or {}
    return lib.get("version") if lib.get("version") is not None else raw.get("version")


def _assessment_line(name, version, lifecycle):
    """The worksheet's first line (owner, 2026-10-14): the assessment in use, its version and its
    status, so the page never leaves the status in question. A long name ends in an ellipsis
    (deep.css); its title holds it whole."""
    life = session.lifecycle_status({"lifecycle": lifecycle})
    return ui.div(
        ui.span(name, class_="deep-ws-name", title=name),
        (ui.span(f"v{version}", class_="deep-ws-ver") if version not in (None, "") else None),
        _status_pill(life),
        class_="deep-ws-assess", **{"data-status": life})


def _report_heading(la):
    """The report's heading: the assessment's name and its status pill."""
    if la is None:
        return ui.h3("Detailed assessment", style="margin:0;")
    return ui.h3(la.assessment_name,
                 _status_pill(session.lifecycle_status(la.raw), cls="deep-report-pill"),
                 style="margin:0;")


def _draft_notice(name, version):
    """What DEEP asks before it uses a Draft (owner, 2026-10-14), once per visit: Use the Draft
    goes on, Cancel leaves everything as it was. Escape and the backdrop do not dismiss it."""
    return ui.modal(
        _assessment_line(name, version, "draft"),
        ui.p(session.status_note("draft"), class_="deep-draft-note"),
        title="Draft assessment",
        footer=ui.TagList(ui.modal_button("Cancel"),
                          ui.input_action_button("draft_accept", "Use the Draft",
                                                 class_="btn-primary")),
        easy_close=False)


def _draft_pending_block(entry, *, several: bool = False):
    """Basin when only Drafts cover the site and none is in use (owner, 2026-10-14): the Draft
    that applies and the way to use it (or Choose, when several do), through the notice."""
    ref = entry.get("defaultRef") or ""
    version = (entry.get("versionByRef") or {}).get(ref)
    line = " · ".join(x for x in (entry.get("regionName") or "",
                                   f"v{version}" if version else "") if x)
    return ui.div(
        ui.div(ui.span("Assessment", class_="deep-pane-label"), _status_pill("draft"),
               class_="deep-pane-head"),
        ui.div(entry.get("assessmentName") or entry.get("assessmentId") or "",
               class_="deep-pane-name"),
        (ui.div(line, class_="deep-pane-line") if line else None),
        ui.div(session.status_note("draft"), class_="deep-pane-note"),
        ui.div(ui.input_action_link("change_assessment", "Choose") if several
               else ui.input_action_link("use_draft", "Use the Draft"),
               class_="deep-pane-change"),
        class_="deep-pane-assess is-draft")


def _assessment_pane_block(la, ref, *, can_change: bool, covers_site: bool = True):
    """The resolved-assessment block that sits under the basin card.

    Everything the old Region step said, in the pane that already holds the basin it
    applies to. The version chooser moves behind "Change" because a point resolves to
    one candidate almost every time.
    """
    f = _assessment_facts(la, ref)
    meta = ([f'v{f["version"]}'] if f["version"] else []) + [f["counts"]]
    lines = []
    if f["region"]:
        lines.append(ui.div(f["region"], class_="deep-pane-line"))
    lines.append(ui.div(" · ".join(meta), class_="deep-pane-line"))
    if f["tier"]:
        lines.append(ui.div(f'Reference tier: {f["tier"]}', class_="deep-pane-line"))
    if f["lifecycle"] == "draft":
        lines.append(ui.div(session.status_note("draft"), class_="deep-pane-note"))
    if f["best_available"]:
        lines.append(ui.div("Scores compare the site with the best remaining streams of the "
                            "region, not with unimpaired condition.", class_="deep-pane-note"))
    if not covers_site:
        lines.append(ui.div("This assessment's region does not contain your site.",
                            class_="deep-pane-caution"))
    return ui.div(
        ui.div(ui.span("Assessment", class_="deep-pane-label"), _status_pill(f["lifecycle"]),
               class_="deep-pane-head"),
        ui.div(f["name"], class_="deep-pane-name"),
        *lines,
        (ui.div(ui.input_action_link("change_assessment", "Change"),
                class_="deep-pane-change") if can_change else None),
        class_="deep-pane-assess")


def _no_assessment_block(*, has_candidates: bool = False):
    """Basin's blocked state.

    ``has_candidates`` is the rare case where assessments do cover the point but none
    loaded, i.e. load_ref raised; the picker is still worth offering there.
    """
    if has_candidates:
        return ui.div(
            ui.div("Assessment", class_="deep-pane-label"),
            ui.div("No assessment loaded", class_="deep-pane-name"),
            ui.div("Choose one of the assessments that cover this point.",
                   class_="deep-pane-line"),
            ui.div(ui.input_action_link("change_assessment", "Choose"),
                   class_="deep-pane-change"),
            class_="deep-pane-assess is-blocked")
    return ui.div(
        ui.div("Assessment", class_="deep-pane-label"),
        ui.div("No assessment covers this point", class_="deep-pane-name"),
        ui.div("Detailed scoring needs a published assessment whose region contains your "
               "site. The shaded regions on the map are the areas with coverage.",
               class_="deep-pane-line"),
        class_="deep-pane-assess is-blocked")


def _metric_tip_html(m) -> str:
    """The metric's hover card: its name and how to measure it, nothing else.

    What a curve rests on (its basis, reference sample and caveats) is in the
    report, not on the worksheet (2026-10-04). The text comes
    from :func:`field_form.method_text`, the same concise wording the Get Forms
    dialog and the printed forms use. Raw text may hold '<', '>', '&', so escape it."""
    name = m.get("metricName", m.get("metricId", ""))
    parts = [f'<div class="easi-tip-title">{html.escape(name)}</div>']
    how = field_form.method_text(m)
    if how:
        parts.append('<div class="easi-tip-sec"><span class="easi-tip-lbl">How to measure</span>'
                     f'{html.escape(how)}</div>')
    else:
        parts.append('<div class="easi-tip-sub">Field collection guidance has not been '
                     'provided for this assessment yet.</div>')
    return "".join(parts)


# The engine's progress stages as the assessor sees them: five steps, the
# reach count while the upstream trace and the catchment union run, the
# metric family with its position while the metrics run. Plain words only:
# "hops" (the walk's query levels) never reach the screen (2026-09-07).
_ENGINE_STEPS = {"site": (1, "finding the stream"), "walk": (2, "tracing upstream"),
                 "catchments": (3, "joining catchments"), "union": (3, "joining catchments"),
                 "geometry": (3, "joining catchments"),
                 "reach": (4, "marking the assessment reach"),
                 "metrics": (5, "computing metrics")}
_ENGINE_STEP_COUNT = 5
_ENGINE_FAMILY_TEXT = {"baseflow": "base flow", "dams": "dams", "landcover": "land cover",
                       "roads": "roads", "runoff": "runoff", "soils": "soils",
                       "xsection": "cross-sections"}


def _engine_progress_text(prog: dict, families=None) -> str:
    """The busy-row line while the STAF site engine runs, from the last
    progress event: ``Delineating watershed · step 2 of 5 · tracing upstream,
    42 reaches``. ``families`` is the metric family list the app requested
    (the engine runs them sorted), for the ``(3 of 6)`` position."""
    lead = "Delineating watershed"
    prog = prog or {}
    st = prog.get("stage")
    if st == "done":
        return f"{lead} · finishing"
    step = _ENGINE_STEPS.get(st)
    if step is None:
        return f"{lead} · starting"
    n, what = step
    if n in (2, 3) and prog.get("reaches"):
        count = int(prog["reaches"])
        what += f", {count:,} reach" + ("" if count == 1 else "es")
    if st == "catchments" and prog.get("batch") and (prog.get("batches") or 0) > 1:
        what += f", batch {int(prog['batch'])} of {int(prog['batches'])}"
    if st == "metrics" and prog.get("family"):
        fam = str(prog["family"])
        fams = sorted(families if families is not None else engine_prefill.DEEP_FAMILIES)
        pos = f" ({fams.index(fam) + 1} of {len(fams)})" if fam in fams else ""
        what += f", {_ENGINE_FAMILY_TEXT.get(fam, fam)}{pos}"
    return f"{lead} · step {n} of {_ENGINE_STEP_COUNT} · {what}"


def _engine_reason_text(reason) -> str:
    """The engine's failure reason as the assessor reads it: an unanswered USGS
    HR service in plain words, anything else as the engine said it."""
    text = str(reason or "").strip()
    if text.startswith(_HR_FAILURE_REASONS):
        return _HR_FAILURE_TEXT
    return text or "no detail"


def _engine_line_ui(es: dict, running: bool, prog: dict):
    """The one-line engine status shown in the basin card and the worksheet."""
    st = (es or {}).get("status")
    if running or st == "running":
        return ui.div(_engine_progress_text(prog), class_="deep-engine-line")
    if st == "ok":
        return None      # routine success needs no status message
    if st in ("failed", "refused", "unavailable"):
        return ui.div(f"STAF site engine {st}: {_engine_reason_text(es.get('reason'))}. StreamCat "
                      "values stand in where the reach has them, labeled. Delineate again "
                      "to retry.", class_="deep-engine-line warn")
    return None


def _region_key(regions):
    """The legend's key to the assessment regions (Identify): one swatch per status the map
    shows, in :data:`REGION_STATUS_STYLE`'s order. Each row is a toggle (owner, 2026-10-09):
    www/coverage.js hides and shows that status's regions on the map and in the list, and
    keeps a redrawn key's rows in step. The Layers menu's Assessment regions box hides it with
    the regions (www/coverage.js, deep.css)."""
    rows = []
    for status, style in REGION_STATUS_STYLE.items():
        if status not in regions:
            continue
        rgb = tuple(int(style["fillColor"][i:i + 2], 16) for i in (1, 3, 5))
        swatch = (f"--swatch-line:{style['color']};"
                  f"--swatch-fill:rgba({rgb[0]},{rgb[1]},{rgb[2]},.28);")
        off = status in REGIONS_OFF_AT_START        # Drafts start hidden (owner, 2026-10-14)
        rows.append(ui.div(ui.span(class_="deep-reg-sw", style=swatch),
                           ui.div(style["label"], class_="easi-legend-label"),
                           class_="easi-legend-row deep-reg-row" + (" is-off" if off else ""),
                           role="button", tabindex="0",
                           title=f"{'Show' if off else 'Hide'} {style['label']} regions",
                           **{"data-status": status, "aria-pressed": "false" if off else "true"}))
    if not rows:
        return None
    return ui.div(ui.div("Assessment regions", class_="easi-legend-sub"), *rows,
                  class_="deep-reg-key")


def _legend_ui(step, zoomed, mode, reach, routed, *, coverage=False,
               streams_visible=True, source_visible=False, route_visible=False,
               unavailable=False, regions=()):
    """A compact map key; source details appear only with the optional coverage view.
    ``unavailable`` (the stream service did not answer) replaces the stream rows
    with a short notice and the Try again button, at any zoom. ``regions``: the statuses
    of the assessment regions on the map, keyed on Identify."""
    if step not in (STEP_IDENTIFY, STEP_BASIN):
        return None

    def row(color, label, sub=None, glow=False, fill=False, dashed=False):
        cls = "easi-legend-sw"
        if glow:
            cls += " easi-legend-sw-glow"
        if fill:
            cls += " easi-legend-sw-fill"
        if dashed:
            cls += " easi-legend-sw-dashed"
        return ui.div(ui.span(class_=cls, style=f"--swatch-color:{color};"),
                      ui.div(ui.div(label, class_="easi-legend-label"),
                             ui.div(sub, class_="easi-legend-sub") if sub else None),
                      class_="easi-legend-row")

    rows = [ui.div("Map legend", class_="easi-legend-title")]
    if unavailable:
        # The USGS HR service did not answer: no stream lines are drawn, and
        # nothing is asked again until the user presses Try again.
        rows.append(ui.div(
            ui.div(ui.div("Streams unavailable", class_="easi-legend-label"),
                   ui.div("The USGS stream service is not responding. Try again later.",
                          class_="easi-legend-note")),
            ui.input_action_button("retry_streams", None, icon=_RETRY_ICON,
                                   class_="easi-legend-retry", title="Try again",
                                   **{"aria-label": "Try again"}),
            class_="easi-legend-alert"))
    elif streams_visible:
        if coverage:
            rows.extend([row(FLOWLINE_STYLE["color"], "StreamCat reaches"),
                         row(HR_FLOWLINE_STYLE["color"], "Other streams")])
        else:
            rows.append(row(FLOWLINE_STYLE["color"], "Streams"))
    note = None
    if unavailable:
        pass
    elif not streams_visible:
        note = "Streams are hidden"
    elif not zoomed:
        # on Identify the zoom cue over the map says it (staf_web.zoom_cue)
        note = None if step == STEP_IDENTIFY else "Zoom in to see streams"
    elif mode == "hr-truncated":
        note = "Too many streams to show here. Zoom in."
    elif mode == "hr-partial":
        note = "Some stream lines did not load. Retrying."
    elif mode == "hr-unavailable":
        note = "Stream lines did not load. Retrying."
    elif mode == "hr-only" and coverage:
        note = "StreamCat coverage unavailable here."
    elif mode == "empty":
        note = "No streams in view."
    if note:
        rows.append(ui.div(note, class_="easi-legend-note"))
    if coverage and streams_visible and source_visible and reach:
        name = reach.get("name") or "unnamed stream"
        what = "Downstream source" if routed else "StreamCat source"
        rows.append(row(SCORED_REACH_STYLE["color"], f"{what}: {name}", glow=True))
    if coverage and streams_visible and route_visible:
        rows.append(row(ROUTE_STYLE["color"], "Connection to source", dashed=True))
    if step == STEP_IDENTIFY:
        rows.append(_region_key(regions))
    if step == STEP_BASIN:
        rows.append(row(WATERSHED_STYLE["fillColor"], "Watershed", fill=True))
        rows.append(row(REACH_STYLE["color"], "Assessment reach"))
    return ui.div(*rows, class_="easi-legend")


def _withheld_card(w):
    """A metric the assessment withholds (StreamCurves rule REF-06): one quiet row in
    the metrics card, named and marked Not scored, with the reason on its (i). No
    input and no index; it never enters a function score. The full statement is in
    the report."""
    statement = str(w.get("statement") or
                    "No basis supports this metric in this ecoregion, so no curve was built "
                    "and the metric is not scored.")
    # the tooltip's title already says it
    for prefix in ("Insufficient reference support.", "Held for review."):
        statement = statement.removeprefix(prefix).strip()
    tip = (f'<div class="easi-tip-title">{html.escape(reference_support.withheld_title(w))}</div>'
           f'<div class="easi-tip-sec">{html.escape(statement)}</div>')
    return ui.div(
        ui.div(ui.div(ui.span(w.get("metricName") or w.get("metricId") or "",
                              class_="staf-metric-name"),
                      _info(html_tip=tip), class_="staf-metric-head"),
               class_="staf-metric-main"),
        ui.div(ui.span("Not scored", class_="deep-notscored-tag"), class_="staf-metric-input"),
        {"data-metric-withheld": str(w.get("metricId") or "")},
        class_="staf-metric deep-metric-withheld")


def _unassessed_panel(fn, la, *, eyebrow: str = ""):
    """The page for a function the assessment cannot score: the reason in one
    sentence, then the metrics it considered. Never a score; the ECI's interval
    accounts for it."""
    name = fn.get("functionName") or fn.get("functionId")
    detail = (fn.get("unassessed") or {}).get("metrics") or []
    rows = [_withheld_card(w) for w in detail]
    # a documented gap (functionCoverage.exclusions, StreamCurves COV-01) says why the
    # assessment leaves the function unassessed
    gap = assessments.documented_gap(la, fn.get("functionId")) if la is not None else None
    if gap:
        lead = assessments.gap_line(gap) + "."
        who = str(gap.get("recordedBy") or "").strip()
        when = str(gap.get("recordedAt") or "")[:10]
        rows.insert(0, ui.div(
            ui.div(str(gap.get("justification") or ""), class_="deep-gap-text"),
            (ui.div("Recorded by " + who + (f" on {when}" if when else "") + ".",
                    class_="deep-gap-who") if who else None),
            {"data-function-gap": str(gap.get("reason") or "")},
            class_="deep-gap"))
    # a function whose only candidates are curves awaiting a reviewer has a basis,
    # it is just not cleared yet, so it is not told it has none
    elif detail and all(reference_support.is_held(w) for w in detail):
        lead = "Its candidate curves are held for review, so this function carries no score."
    else:
        lead = ("This assessment has no defensible basis for scoring this function, so it "
                "carries no score.")
    if not rows:
        rows = [ui.div("No metric is assigned to this function in this assessment.",
                       class_="deep-gap deep-gap-text")]
    return ui.div(
        _fn_head(eyebrow, name, ui.span("Not assessed", class_="deep-fn-pill")),
        ui.p(lead + " It does not count as a low score.", class_="deep-fn-lead"),
        ui.div(*rows, class_="sfari-ev-card deep-unassessed-card"),
        {"data-fn": fn.get("functionId"), "data-unassessed": "1"},
        class_="deep-fn-unassessed")


def _withheld_note(la):
    """The rail note naming the functions this assessment scores nothing for
    because every candidate metric was withheld, or None."""
    fns = reference_support.withheld_only_functions(la)
    if not fns:
        return None
    names = ", ".join(str(f.get("functionName") or f.get("functionId")) for f in fns)
    held = [reference_support.is_held(w) for f in fns for w in f.get("metrics") or []]
    lead = ("Not scored for insufficient reference support" if not any(held) else
            "Not scored while their curves are held for review" if all(held) else
            "Not scored")
    return ui.div(f"{lead}: {names}.", class_="sfari-coverage-note deep-withheld-note")


def _stepper(active):
    """Step navigator. Plain data-step anchors rather than Shiny action links, matching
    EASI and SFARI: www/measure.js delegates a click to one `step_nav` event, so the left
    pane and the worksheet rail cannot register the same input id while both are briefly
    in the DOM during a step change. tabindex is carried because an anchor with no href
    is not focusable, which is the one thing input_action_link gave for free.
    """
    done = True
    items = []
    for key, label in STEP_LABELS:
        cls = "easi-step"
        if key == active:
            cls += " active"; done = False
        elif done:
            cls += " done"
        attrs = {"data-step": key, "role": "button", "tabindex": "0"}
        if key == active:
            attrs["aria-current"] = "step"
        items.append(ui.tags.a(label, attrs, class_=cls))
    return ui.div(*items, class_="easi-steps")


# --------------------------------------------------------------------------- #
# STAF top banner — a single link back to the STAF site; cross-links to the
# other tier apps were removed to keep the banner minimal. STAF_LINKS still
# carries every app URL: it is the in-app half of the URL mirror (docs/_data/
# apps.yml; the site-link tests check it). EASI, SFARI and DEEP open in the STAF
# web app on GitHub Pages (?tool=; owner, 2026-10-18; the Posit STAF app stays up,
# unlinked, until it is retired); StreamCurves ships as StreamCurves Desktop, so
# "curves" is its latest release.
# --------------------------------------------------------------------------- #
STAF_LINKS = {
    "home":   "https://usace-wrises.github.io/staf/",
    "easi":   "https://usace-wrises.github.io/staf/app/?tool=easi",
    "sfari":  "https://usace-wrises.github.io/staf/app/?tool=sfari",
    "curves": "https://github.com/USACE-WRISES/staf/releases/latest",
    "deep":   "https://usace-wrises.github.io/staf/app/?tool=deep",
}

#: the assessment-regions sidebar's close chevron, drawn in the text colour
_CHEVRON_SVG = ('<svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false" '
                'fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" '
                'stroke-linejoin="round"><path d="{}"/></svg>')
_CHEVRON_RIGHT = _CHEVRON_SVG.format("M6 3.5L10.5 8 6 12.5")
#: the closed sidebar's button: a panel opening on the right
_PANEL_ICON = ('<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true" focusable="false" '
               'fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round">'
               '<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="1.75"/>'
               '<path d="M9.75 2.75v10.5"/><path d="M9.75 2.75h2.75a1.75 1.75 0 0 1 1.75 1.75v7a1.75 1.75 '
               '0 0 1-1.75 1.75H9.75z" fill="currentColor" fill-opacity=".22" stroke="none"/></svg>')


def staf_topnav():
    return ui.div(
        ui.tags.a("STAF", href=STAF_LINKS["home"], class_="staf-topnav-link",
                  target="_blank", rel="noopener"),
        class_="staf-topnav",
    )


# --------------------------------------------------------------------------- #
# Page: DEEP on its own, or as one tool of the STAF app (apps/staf)
# --------------------------------------------------------------------------- #
# The STAF app hosts DEEP as a Shiny module beside EASI and SFARI: it draws its
# own header, loads HEAD once per tool and uses the module pieces at the end of
# this block, which give every id the tool's prefix. The body's data-staf-ns
# attribute tells the shared scripts (www/staf/staf-ns.js) which prefix to post
# to. The coverage panel's ids (deep-cov-*) are DEEP's own, unique on any page.
TOOL_KEY = "deep"
TOOL_NAME = "DEEP"
TOOL_FULL_NAME = "Detailed Evaluation of Ecosystem Processes"

# head assets in load order; staf/ holds the scripts and styles every STAF tool shares
HEAD = (ui.tags.link(rel="stylesheet", href="styles.css?v=27"),
        ui.tags.link(rel="stylesheet", href="deep.css?v=18"),
        ui.tags.link(rel="stylesheet", href="staf/staf.css?v=11"),
        ui.tags.link(rel="stylesheet", href="staf/metric-rows.css?v=1"),
        ui.tags.script(src="staf/staf-ns.js?v=1", defer=""),
        ui.tags.script(src="staf/geocode-autocomplete.js", defer=""),
        ui.tags.script(src="staf/legend-dock.js?v=4", defer=""),
        ui.tags.script(src="staf/tooltip.js", defer=""),
        ui.tags.script(src="staf/coord-entry.js", defer=""),
        ui.tags.script(src="staf/report-ready.js?v=2", defer=""),
        ui.tags.script(src="staf/unsaved-guard.js?v=4", defer=""),
        ui.tags.script(src="staf/scenarios.js?v=2", defer=""),
        ui.tags.script(src="staf/metric-rows.js?v=1", defer=""),
        ui.tags.script(src="measure.js?v=8", defer=""),
        ui.tags.script(src="coverage.js?v=12", defer=""))


def _nav_actions(prefix=""):
    """The header's actions, the same in every STAF tool: New, Open, Save, About and Help.
    ``prefix`` is the URL prefix of this tool's www/ (unused here)."""
    return staf_web.nav_actions()


def _header_center(prefix=""):
    """The middle of the header: DEEP has no control there."""
    return None


def _header():
    return ui.div(
        ui.span(TOOL_NAME, ui.tags.small(TOOL_FULL_NAME), class_="easi-brand"),
        staf_topnav(),
        _nav_actions(),
        class_="easi-header",
    )


def _tool_body(prefix="", *, header=None):
    """The map, the coverage panel, the panes and the legend; ``header`` is the standalone
    app's own."""
    return ui.div(
        header,
        ui.div(
            output_widget("map", height="100%") if _HAS_MAP
            else ui.div("Map requires ipyleaflet + shinywidgets.", class_="text-muted p-3"),
            class_="easi-map-wrap",
        ),
        # Assessment regions (owner, 2026-10-05): a right sidebar that mirrors the left pane,
        # with a search over the Level III regions. Closed, it is a button in the map's
        # top-right controls, under Layers (www/coverage.js docks it there and fills the list
        # and its count; it draws the regions on the map too); www/deep.css lays it out. Both
        # ids are DEEP's own on any page.
        ui.div(
            ui.tags.button(ui.HTML(_PANEL_ICON), ui.span("Assessment regions", class_="deep-cov-tab-label"),
                           ui.span(class_="deep-cov-tab-count"), type="button",
                           class_="deep-cov-tab", title="Show the assessment regions",
                           **{"aria-controls": "deep-cov-panel", "aria-expanded": "false"}),
            ui.div(
                ui.div(ui.span("Assessment regions", class_="deep-cov-title"),
                       ui.span(class_="deep-cov-count"),
                       ui.tags.button(ui.HTML(_CHEVRON_RIGHT), type="button", class_="deep-cov-close",
                                      title="Hide the assessment regions",
                                      **{"aria-label": "Hide the assessment regions"}),
                       class_="easi-pane-head deep-cov-head"),
                ui.div(id="deep-cov-body", class_="deep-cov-body"),
                {"data-flow-zoom": str(FLOW_ZOOM), "aria-label": "Assessment regions"},
                id="deep-cov-panel", class_="deep-cov-panel", role="complementary",
            ),
            class_="deep-cov",
        ),
        # Stream legend: legend-dock.js moves this wrapper into the map's
        # top-right control stack under the layers button. The card look lives
        # on the rendered content, so an empty output shows nothing.
        ui.div(ui.output_ui("stream_legend"), class_="easi-legend-panel"),
        ui.output_ui("worksheet"),
        ui.div(ui.output_ui("leftpane"), class_="easi-leftpane"),
        ui.output_ui("readout"),
        ui.output_ui("flow_loading"),
        staf_web.zoom_cue_output(),
        ui.output_ui("cursor_style"),
        staf_web.tool_root_attrs(TOOL_KEY),
        class_="easi-shell",
    )


app_ui = ui.page_fillable(
    ui.head_content(*HEAD),
    ui.busy_indicators.use(pulse=False),
    _tool_body(header=_header()),
    title="DEEP · Detailed Stream Assessment",
    padding=0,
    fillable=True,
)

# the STAF app's module pieces (tool_server follows the server)
tool_nav_ui = module.ui(_nav_actions)
tool_center_ui = module.ui(_header_center)
tool_body_ui = module.ui(_tool_body)


def _auto_measure_key(la, delineation):
    """Cache key for the desktop auto-measure guard (``computed_for``).

    Scopes the "already computed" check to the combination of assessment
    identity + published version + delineated site, so re-running the SAME
    assessment at a DIFFERENT site (or a newer library version) recomputes
    instead of reusing the stale prefill. Site identity is the snapped COMID plus
    snapped lat/lon rounded to 6 decimals (~0.1 m).
    """
    dl = (delineation or {}).get("delineation") or {}
    lat = dl.get("snapped_lat")
    lon = dl.get("snapped_lon")
    version = ((getattr(la, "raw", None) or {}).get("library") or {}).get("version")
    return (
        la.assessment_id,
        version,
        dl.get("comid"),
        None if lat is None else round(float(lat), 6),
        None if lon is None else round(float(lon), 6),
    )


def _parse_assessment_ref(raw_ref):
    """Parse an ``?assessment=`` deep-link value into ``(assessmentId, version|None)``.

    Accepts a bare id (``co-sqt-adapted``) or ``id@version`` (``co-sqt-adapted@2``). A
    missing/blank ref -> ``(None, None)``; a non-integer version -> version None (the id is
    still honored). DEEP bakes only the latest version per id, so the version is advisory:
    the caller loads the latest and notes any mismatch.
    """
    if not raw_ref:
        return None, None
    ref = str(raw_ref).strip()
    if "@" in ref:
        aid, _, ver = ref.rpartition("@")
        aid = aid.strip()
        ver = ver.strip()
        req = None
        if ver:
            try:
                req = int(ver)
            except ValueError:
                req = None
        return (aid or None), req
    return (ref or None), None


def _valid_lookup_point(point):
    """A real saved/snapped coordinate pair, never empty or non-finite input."""
    try:
        lat, lon = float(point[0]), float(point[1])
        return math.isfinite(lat) and math.isfinite(lon) and -90 <= lat <= 90 and -180 <= lon <= 180
    except (TypeError, ValueError, IndexError, KeyError):
        return False


def _saved_lookup_point(d):
    """Restore the assessment point, keeping an HR site separate from its source reach."""
    dd = d.get("delineation") if isinstance(d.get("delineation"), dict) else {}
    ci = d.get("ctx_inputs") if isinstance(d.get("ctx_inputs"), dict) else {}
    top_anchor = d.get("siteAnchor") if isinstance(d.get("siteAnchor"), dict) else {}
    context_anchor = ci.get("siteAnchor") if isinstance(ci.get("siteAnchor"), dict) else {}
    anchor = next((a for a in (top_anchor, context_anchor) if comid_anchor.comid(a) is not None),
                  top_anchor or context_anchor)
    clicked = anchor.get("clickedStream") if isinstance(anchor.get("clickedStream"), dict) else {}
    scored = anchor.get("scoredReach") if isinstance(anchor.get("scoredReach"), dict) else {}
    choices = [(dd.get("snapped_lat"), dd.get("snapped_lon")),
               (clicked.get("snapLat"), clicked.get("snapLon")),
               (ci.get("lat"), ci.get("lon"))]
    if not comid_anchor.is_routed(anchor):
        choices.append((scored.get("snapLat"), scored.get("snapLon")))
    for point in choices:
        if _valid_lookup_point(point):
            return (float(point[0]), float(point[1]), 0.0,
                    dd.get("nhdplus_id") or clicked.get("nhdplusId"))
    return None


def _lookup_is_ready(state, point, anchor, generation):
    return (state.get("status") == "ready" and state.get("generation") == generation
            and _valid_lookup_point(point) and comid_anchor.comid(anchor) is not None)


def server(input, output, session_):  # noqa: C901
    current_step = reactive.value(STEP_IDENTIFY)
    snapped_point = reactive.value(None)
    flow_geojson = reactive.value(None)
    delin = reactive.value(None)
    stage = reactive.value("")
    view_bbox = reactive.value(None)
    last_view_change = reactive.value(0.0)
    fetched_bbox = reactive.value(None)
    view_bounds = reactive.value(None)     # (south, west, north, east) of the viewport | None

    loaded_assessment = reactive.value(None)          # LoadedAssessment | None
    selected_ref = reactive.value(None)               # "id@vN" resolved on Basin
    covering_cache = reactive.value([])               # the list the open picker rendered
    measured_values = reactive.value({})              # {metricId: {value, na, note, origin, source}}

    # ---- scenarios (2026-10-03): Existing Conditions plus optional alternatives. The active
    # scenario's values live in measured_values; the others wait in _sc. Desktop values the app
    # computes for the site go into every scenario. ----
    _sc = {"set": ScenarioSet(), "dialog": None}
    scenario_rev = reactive.value(0)      # any scenario change: the chip, compare and report re-read
    scenario_nonce = reactive.value(0)    # a switch: the metric panel re-reads its values
    # the last desktop fill, (its site key, the values): what a Blank scenario starts with
    _desktop = {"fill": None}

    def _bump_scenarios(switched=False):
        with reactive.isolate():
            scenario_rev.set(scenario_rev() + 1)
            if switched:
                scenario_nonce.set(scenario_nonce() + 1)

    def _values_now():
        with reactive.isolate():
            return copy.deepcopy(measured_values())

    def _show_values(state):
        measured_values.set(copy.deepcopy((state or {}).get("measured_values") or {}))

    def _reset_scenarios():
        _sc["set"] = ScenarioSet()
        _bump_scenarios(switched=True)

    def _scenario_values():
        """[(scenario, measured values)] in order, the active scenario's read live."""
        sset = _sc["set"]
        live = measured_values()
        return [(sc_, live if sc_.id == sset.active else ((sc_.state or {}).get("measured_values") or {}))
                for sc_ in sset.items]

    def _desktop_start():
        """A Blank scenario: what a fresh assessment of this site starts with, the desktop values
        the app fills in by itself and the curve sets it preselects; nothing the assessor entered.
        A fill still running reaches it when it lands, as it reaches every scenario."""
        la, d = loaded_assessment(), delin()
        held = _desktop["fill"]
        mv = (copy.deepcopy(held[1]) if held and la is not None and d
              and held[0] == _auto_measure_key(la, d) else {})
        if la is not None and d is not None:
            for mid, label in (reference_support.auto_strata(la, d) or {}).items():
                cur = dict(mv.get(mid) or {})
                cur["stratum"], cur["stratumAuto"] = label, True
                mv[mid] = cur
        return {"measured_values": mv}

    def _stored_scenarios():
        """The scenarios not on screen, whose values wait in _sc."""
        sset = _sc["set"]
        return [sc_ for sc_ in sset.items if sc_.id != sset.active]

    def _switch_scenario(sid):
        sset = _sc["set"]
        if sid == sset.active:
            return
        sset.set_state(sset.active, {"measured_values": _values_now()})
        sset.select(sid)
        _show_values(sset.current.state)
        _bump_scenarios(switched=True)

    def _session_scenarios():
        """The assessment file's scenarios: every scenario's values, the shown one's read live."""
        return assessment_file.scenarios_block(_sc["set"], {"measured_values": _values_now()})

    def _restore_scenarios(block):
        """An opened file's scenarios, the one shown when it was saved on screen."""
        sset = assessment_file.scenario_set(block)
        _sc["set"] = sset
        _show_values(sset.current.state)
        _bump_scenarios(switched=True)

    def _merge_into_stored(updates):
        """Fill each stored scenario by the rule the screen uses: ``updates(values)`` changes a
        copy of its values in place and says whether anything changed."""
        changed = False
        for sc_ in _stored_scenarios():
            mv = copy.deepcopy((sc_.state or {}).get("measured_values") or {})
            if updates(mv):
                sc_.state = {"measured_values": mv}
                changed = True
        if changed:
            _bump_scenarios()

    def _comparison(rows=None):
        rows = rows if rows is not None else _scenario_values()
        la = loaded_assessment()
        return deep_book.comparison(la, [sc_.name for sc_, _mv in rows],
                                    [deep_book.score(la, mv) for _sc_, mv in rows])

    # Leave-page guard: warn while the site and the assessor's entries differ from the last Save
    # or Open (desktop values the app fills in by itself do not count).
    _saved_fp = reactive.value(None)
    _unsaved_sent = {"dirty": None}

    def _work_fp():
        dd = (delin() or {}).get("delineation") or {}
        scenario_rev()
        rows = [(sc_.id, sc_.name, sc_.description, _own_entries(mv)) for sc_, mv in _scenario_values()]
        if not dd and not any(r[3] for r in rows) and len(rows) == 1 and not rows[0][2]:
            return None
        site = [dd.get(k) for k in ("nhdplusid", "comid", "snapped_lat", "snapped_lon")]
        la = loaded_assessment()
        return staf_web.state_fingerprint(site, getattr(la, "assessment_id", None) if la else None, rows)

    @reactive.effect
    async def _publish_unsaved():
        fp = _work_fp()
        dirty = fp is not None and fp != _saved_fp()
        if dirty != _unsaved_sent["dirty"]:
            _unsaved_sent["dirty"] = dirty
            await session_.send_custom_message(staf_web.UNSAVED_MESSAGE,
                                               {"dirty": dirty, "ns": str(session_.ns)})
    current_fn = reactive.value(0)
    compute_nonce = reactive.value(0)          # bumped when desktop-compute merges values
    computed_for = reactive.value(None)        # (assessmentId, version, site) already desktop-computed
    hr_geojson = reactive.value(None)          # NHDPlus HR flowlines in the viewport | None
    streams_mode = reactive.value(None)        # network_display mode of the drawn layers | None
    streams_down = reactive.value(False)       # the automatic stream retries ran out: no
    #                                            stream request until Try again or an answer
    streams_retry_due = reactive.value(None)   # time.monotonic() of the next automatic retry | None
    streams_kick = reactive.value(0)           # bumped to ask again for the box in view
    _streams_retries = {"count": 0, "down_at": None}
    zoomed_in = reactive.value(False)          # zoom >= FLOW_ZOOM (the legend reads this, not the view)
    zoom_nudge = reactive.value(0)             # map clicks while zoomed out: each pulses the zoom cue
    _zoom_cue = staf_web.ZoomCue()
    site_anchor = reactive.value(None)         # the StreamCat reach classification of the point | None
    evidence_reach = reactive.value(None)      # {"comid", "name"} of the glowing V2 reach | None
    engine_state = reactive.value({"status": "idle"})   # the STAF site engine on this site
    _engine_prog = {"stage": None, "reaches": None, "hops": None, "family": None,
                    "batch": None, "batches": None}
    _no_watershed: dict = {}                   # the pending continuation after an engine failure

    # The Draft notice (owner, 2026-10-14): a Draft is for research and regional assessment
    # development only, so DEEP asks before it uses one, once per visit (this session; nothing
    # is stored). Every way an assessment comes into use goes through the gate: the automatic
    # pick at Basin, Use the Draft, the Change dialog, a link and Open.
    _draft = {"accepted": False, "pending": None, "asked": None}
    drafts_shown = reactive.value(False)        # Draft is on in the map's legend (coverage.js)

    def _through_draft_notice(raw, proceed) -> bool:
        """Run ``proceed()`` now, unless ``raw`` (the bundle about to be in use) is a Draft not
        yet accepted this visit: then show the notice, and Use the Draft runs it. True when it
        ran now."""
        if _draft["accepted"] or session.lifecycle_status(raw or {}) != "draft":
            proceed()
            return True
        _cancel_report()                         # a finishing report must not replace the notice
        _draft["pending"] = proceed
        raw = raw or {}
        ui.modal_show(_draft_notice(raw.get("assessmentName") or raw.get("assessmentId") or "",
                                    _version_of(raw)))
        return False

    @reactive.effect
    @reactive.event(input.draft_accept)
    def _draft_accepted():
        proceed, _draft["pending"] = _draft["pending"], None
        _draft["accepted"] = True
        ui.modal_remove()
        if proceed is not None:
            proceed()

    @reactive.effect
    @reactive.event(input.coverage_drafts)
    def _drafts_toggled():
        drafts_shown.set(input.coverage_drafts() is True)

    # One-shot deep-link ingest from the URL query string:
    #   ?assessment=<assessmentId>            -> load that library/predefined assessment (latest)
    #   ?assessment=<assessmentId>@<version>  -> same, noting when the requested version is not
    #                                            the latest available (DEEP bakes only the latest)
    # Id-based only: the arbitrary local-path ``?handoff=`` opener was removed (Part A4). A
    # draft is previewed by publishing it, then opening it by id@version.
    _url_ingested = reactive.value(False)

    @reactive.effect
    def _ingest_url_params():
        if _url_ingested():
            return
        try:
            search = session_.clientdata.url_search()
        except Exception:  # noqa: BLE001
            return
        if not search:
            return  # none present yet — wait for a real value before deciding
        _url_ingested.set(True)
        from urllib.parse import parse_qs

        params = parse_qs(search.lstrip("?"))
        aid, req_version = _parse_assessment_ref((params.get("assessment") or [None])[0])
        if not aid:
            return
        # Resolve to an exact ref. A requested version that exists loads exactly; an
        # absent one falls back to the default version with a warning.
        requested_ref = f"{aid}@v{req_version}" if req_version is not None else None
        resolved_ref = requested_ref if (requested_ref and config.load_ref(requested_ref)) \
            else config.default_ref_for(aid)
        if not resolved_ref:
            ui.notification_show(f"Could not open the linked assessment {aid!r}.",
                                 type="error", duration=8)
            return
        try:
            la = assessments.load_ref(resolved_ref)
        except Exception as exc:  # noqa: BLE001
            ui.notification_show(f"Could not open the linked assessment: {exc}",
                                 type="error", duration=8)
            return

        def _open():
            loaded_assessment.set(la); selected_ref.set(resolved_ref)
            _coverage["focus"] = True                    # the map shows the linked region
            measured_values.set({}); current_fn.set(0)
            _reset_scenarios()
            current_step.set(STEP_IDENTIFY)
            if requested_ref and resolved_ref != requested_ref:
                ui.notification_show(
                    f"Requested v{req_version} of {la.assessment_name} is not available; "
                    f"loaded {resolved_ref.split('@')[-1]} instead.", type="warning", duration=7)
            else:
                ui.notification_show(f"Loaded {la.assessment_name} from link.",
                                     type="message", duration=4)
        # a linked Draft opens after its notice; Cancel opens DEEP with nothing loaded
        _through_draft_notice(la.raw, _open)

    # Assessment regions (www/coverage.js): the outlines of the available assessments for the
    # sidebar and the map layer, sent once per session in answer to the page's ready handshake
    # (the page keeps them, and pings until the first answer lands: each answer is ~1.2 MB).
    # deep_coverage_current says which assessment is in use (the site's, or a linked one; a link
    # asks the map to show its region once) and whether the regions take clicks (Identify only).
    _coverage = {"sent": False, "focus": False}
    region_statuses = reactive.value(())        # the statuses the map's regions show (legend)

    def _coverage_state():
        la = loaded_assessment()
        focus, _coverage["focus"] = _coverage["focus"], False
        return {"assessmentId": la.assessment_id if la is not None else None,
                "identify": current_step() == STEP_IDENTIFY, "focus": focus}

    @reactive.effect
    @reactive.event(input.coverage_ready)
    async def _send_coverage():
        if _coverage["sent"]:
            return
        _coverage["sent"] = True
        payload = []
        for f in assessments.library_region_features().get("features") or []:
            p = f.get("properties") or {}
            life = session.lifecycle_status({"lifecycle": p.get("lifecycle")})
            payload.append({
                "assessmentId": p.get("assessmentId"),
                "name": p.get("regionName") or p.get("assessmentName") or p.get("assessmentId"),
                "code": p.get("regionCode") or "",
                "version": p.get("version"),
                "status": session.status_label(life),
                "lifecycle": life,
                "certified": life == "certified",
                "geometry": f.get("geometry"),
            })
        region_statuses.set(tuple(sorted({p["lifecycle"] for p in payload})))
        await session_.send_custom_message("deep_coverage", {"features": payload})
        await session_.send_custom_message("deep_coverage_current", _coverage_state())

    @reactive.effect
    async def _send_coverage_current():
        await session_.send_custom_message("deep_coverage_current", _coverage_state())

    _layers: dict = {"flow": None, "hrflow": None, "route": None, "scored": None,
                     "marker": None, "ws": None, "reach": None}
    coverage_enabled = reactive.value(False)
    streams_visible = reactive.value(True)
    source_geometry = reactive.value((False, False))  # glow, connector available
    _map_pick = {"generation": 0}  # reject asynchronous results from superseded picks
    source_lookup = reactive.value({"status": "idle", "generation": 0, "attempt": 0, "detail": ""})
    _lookup_progress: dict = {}     # worker-owned plain progress, keyed by launch generation
    _lookup_request: dict = {}      # retry the selected point without moving it
    _delin_generation = reactive.value(None)
    _engine_generation = {"value": None}
    _report_serial = {"value": 0}
    _report_request = reactive.value(None)
    _report_state = reactive.value({"busy": False, "requestId": 0, "opened": False})

    def _set_lookup(status, *, attempt=0, detail=""):
        value = {"status": status, "generation": _map_pick["generation"],
                 "attempt": attempt, "detail": detail}
        with reactive.isolate():
            if source_lookup() != value:
                source_lookup.set(value)

    def _source_ready(d=None):
        generation = _map_pick["generation"]
        anchor = site_anchor()
        if not _lookup_is_ready(source_lookup(), snapped_point(), anchor, generation):
            return False
        if d is not None:
            return (_delin_generation() == generation
                    and comid_anchor.comid(d.get("siteAnchor")) == comid_anchor.comid(anchor))
        return True

    def _current_delineation():
        source_lookup()  # generation changes must also invalidate downstream navigation
        return delin() is not None and _delin_generation() == _map_pick["generation"]

    def _engine_running():
        source_lookup()  # a new pick invalidates renderers while the old worker drains
        return (_engine_generation["value"] == _map_pick["generation"]
                and engine_task.status() == "running")

    def _remove_layer(key):
        lyr = _layers.get(key)
        if lyr is not None:
            if key in ("scored", "route"):
                _stream_layers.remove_source(key)
            else:
                try:
                    _MAP.remove(lyr)
                except Exception:  # noqa: BLE001
                    pass
            _layers[key] = None
            if key in ("scored", "route"):
                source_geometry.set((_layers["scored"] is not None,
                                     _layers["route"] is not None))

    def _add_layer(key, layer):
        _remove_layer(key)
        if key in ("scored", "route"):
            _stream_layers.set_source(key, layer)
        else:
            _MAP.add(layer)
        _layers[key] = layer
        if key in ("scored", "route"):
            source_geometry.set((_layers["scored"] is not None,
                                 _layers["route"] is not None))

    # ---- persistent map (built once; mutated in place) ----
    if _HAS_MAP:
        _stream_layers = _StreamMapLayers()
        _layers.update(flow=_stream_layers.flow, hrflow=_stream_layers.hrflow)

        @reactive.effect
        @reactive.event(input.streamcat_coverage)
        def _coverage_view():
            enabled = input.streamcat_coverage() is True
            coverage_enabled.set(enabled)
            _stream_layers.set_coverage(enabled)

        @reactive.effect
        @reactive.event(input.streams_visible)
        def _streams_visibility():
            streams_visible.set(input.streams_visible() is not False)

        clicked = reactive.value(None)

        def _on_map_interaction(**kwargs):
            if kwargs.get("type") == "click":
                c = kwargs.get("coordinates")
                if c:
                    clicked.set((float(c[0]), float(c[1])))

        def _build_map():
            mp = Map(center=(39.5, -98.35), zoom=4, max_zoom=19, scroll_wheel_zoom=True,
                     layout=Layout(height="100%"))
            mp.clear_layers()
            mp.add(TileLayer(url=USGS_IMAGERY_URL, name="USGS Imagery", base=True,
                             attribution=USGS_ATTR, max_native_zoom=16, max_zoom=19))
            mp.add(TileLayer(url=USGS_TOPO_URL, name="USGS Topo", base=True,
                             attribution=USGS_ATTR, max_native_zoom=16, max_zoom=19))
            mp.add(TileLayer(url=USGS_HYDRO_URL, name="NHD Hydrography", base=False,
                             opacity=0.85, attribution=USGS_ATTR, max_native_zoom=16, max_zoom=19))
            # top-right; legend-dock.js docks the legend under this button, and both move
            # left of the assessment-regions sidebar while it is open (deep.css)
            mp.panes = STREAM_PANES
            mp.add(_stream_layers.group)
            mp.add(LayersControl(position="topright"))
            mp.add(ScaleControl(position="bottomright", metric=True, imperial=True))
            mp.on_interaction(_on_map_interaction)
            return mp

        _MAP = _build_map()

        @render_widget
        def map():  # noqa: A001
            return _MAP

        @reactive.calc
        def _view():
            return reactive_read(_MAP, "zoom"), reactive_read(_MAP, "center")

        @reactive.effect
        def _track_view():
            import time
            z, c = _view()
            bounds = reactive_read(_MAP, "bounds")
            val = None
            if c and z is not None and z >= FLOW_ZOOM:
                # The padded fetch box around the center (viewport.fetch_box):
                # wider than tall from zoom 15, so a pan of a few hundred
                # pixels stays inside it and needs no fetch (2026-09-02).
                val = viewport.fetch_box(float(c[0]), float(c[1]), float(z))
            view_bbox.set(val)
            zoomed_in.set(val is not None)     # a bool: repeated sets never invalidate
            view_bounds.set(viewport.view_from_bounds(bounds))
            last_view_change.set(time.monotonic())

        @reactive.effect
        def _settle_and_fetch():
            import time
            bbox = view_bbox()
            changed = last_view_change()
            down = streams_down()
            streams_kick()                          # an automatic retry asks again
            if bbox is None:
                with reactive.isolate():
                    fetched_bbox.set(None)
                    _stream_layers.clear_streams()
                    flow_geojson.set(None); hr_geojson.set(None)
                    streams_mode.set(None)
                return
            elapsed = time.monotonic() - changed
            if elapsed < 0.5:
                reactive.invalidate_later(0.5 - elapsed + 0.02)
                return
            with reactive.isolate():
                # Fetch only when the viewport left the box last fetched: a pan
                # inside the margin or a zoom in keeps the lines it already has.
                # A truncated box drew nothing, so a zoom in (a smaller box)
                # asks again.
                fetched = fetched_bbox()
                refine = (streams_mode() == "hr-truncated" and fetched is not None
                          and viewport.area_deg2(bbox) < viewport.area_deg2(fetched))
                if not (viewport.needs_fetch(view_bounds(), fetched) or refine):
                    return
                fetched_bbox.set(bbox)
            streams_task.cancel()                   # a newer box replaces a slower one; its
            #                                         tiles still finish into the cache
            streams_task(bbox, down)                # retries ran out: stored tiles only

        @reactive.extended_task
        async def streams_task(bbox: tuple, offline: bool = False) -> dict:
            # Both networks fetched side by side, then split by the click rule
            # (deep.network_display), all on the worker thread. ``offline``: the
            # automatic retries ran out, so only stored HR tiles are drawn.
            res = await anyio.to_thread.run_sync(
                lambda: network_display.fetch_streams(bbox, tol_ft=SNAP_TOL_FT, offline=offline))
            return {**res, "offline": offline}

        def _streams_gap(offline: bool):
            """Some or all of the view's HR tiles did not answer: what arrived is
            drawn, and the rest is asked again after 15, 30 and 60 seconds. After
            the last retry (the cap) nothing more is asked until Try again or an
            answer from the service; pans draw stored tiles only."""
            import time
            with reactive.isolate():
                if offline or streams_down():
                    return
                n = _streams_retries["count"]
                if n >= len(STREAM_RETRY_DELAYS_S):
                    streams_retry_due.set(None)
                    _streams_retries["down_at"] = time.monotonic()
                    streams_down.set(True)
                    return
                _streams_retries["count"] = n + 1
                streams_retry_due.set(time.monotonic() + STREAM_RETRY_DELAYS_S[n])

        def _streams_reset():
            """The retry count starts over (an answered view, or Try again)."""
            _streams_retries["count"] = 0
            _streams_retries["down_at"] = None
            with reactive.isolate():
                streams_retry_due.set(None)
                if streams_down():
                    streams_down.set(False)

        def _resume_if_answered():
            """After the retries ran out, an answer from the service (a pick, a
            delineation) brings the map back: ask again for the box in view."""
            with reactive.isolate():
                if streams_down() and hr_site.answered_since(_streams_retries["down_at"]):
                    fetched_bbox.set(None)
                    _streams_reset()

        def _pick_outage():
            """A pick's HR request went unanswered: say so, never the miss text.
            The map keeps what it drew and its own retries."""
            ui.notification_show(_STREAMS_DOWN_TEXT, type="warning", duration=5,
                                 id="streams_down")

        @reactive.effect
        def _apply_streams():
            try:
                res = streams_task.result()
            except Exception:
                return
            with reactive.isolate():
                fetched = fetched_bbox()
                if fetched is None or tuple(res.get("bbox") or ()) != tuple(fetched):
                    return                          # torn down or a stale box
                mode = res.get("mode")
                flow_geojson.set(res.get("v2"))     # raw networks: the click rule's input
                hr_geojson.set(res.get("hr"))
                _stream_layers.set_data(res["covered"], res["uncovered"])
                if streams_mode() != mode:
                    streams_mode.set(mode)
                if mode in ("hr-unavailable", "hr-partial"):
                    _streams_gap(bool(res.get("offline")))
                elif not res.get("offline"):
                    _streams_reset()                # the service answered the whole view

        @reactive.effect
        def _streams_retry_timer():
            import time
            due = streams_retry_due()
            if due is None:
                return
            wait = due - time.monotonic()
            if wait > 0:
                reactive.invalidate_later(wait + 0.05)
                return
            with reactive.isolate():
                streams_retry_due.set(None)
                fetched_bbox.set(None)              # ask again for the box in view
                streams_kick.set(streams_kick() + 1)

        @reactive.effect
        @reactive.event(input.retry_streams)
        def _retry_streams():
            # The legend's Try again: the automatic retries start over, for the
            # box in view.
            if not streams_down():
                return      # a second press while the retry runs changes nothing
            fetched_bbox.set(None)
            _streams_reset()

        @reactive.effect
        @reactive.event(clicked)
        def _handle_click():
            if current_step() != STEP_IDENTIFY:
                return
            if not zoomed_in():
                # No streams are drawn this far out: the zoom cue answers the click
                # (owner, 2026-10-05), and the point already placed stays.
                zoom_nudge.set(zoom_nudge() + 1)
                return
            # A pick never waits on the map: drawn lines settle it, else the
            # tiles under the click are asked for (the engine's pick policy).
            _map_pick["generation"] += 1
            lat, lon = clicked()
            _begin_pick()
            # The viewport's stream vectors, when loaded, settle the click
            # without a fetch; otherwise the engine's HR client snaps it.
            fc = hr_geojson()
            hit = (flowlines.nearest_point_on_lines(fc, lat, lon, id_prop="nhdplusid")
                   if fc else None)
            if hit and hit[2] <= SNAP_TOL_FT:
                _apply_snap(hit, click=(lat, lon))
            else:
                click_snap_task(lat, lon, _map_pick["generation"])

        def _place_pin(slat: float, slon: float):
            """The pin and the coordinate inputs on the snapped point, at once.
            An HR click used to wait for the routing before anything moved on
            the map (2026-09-04). An existing marker moves in place."""
            marker = _layers.get("marker")
            if marker is not None and marker in _MAP.layers:
                marker.location = (slat, slon)
            else:
                _add_layer("marker", _point_marker(slat, slon))
            ui.update_numeric("lat", value=round(slat, 5))
            ui.update_numeric("lon", value=round(slon, 5))

        def _clear_anchor_state():
            # A new pick invalidates the last StreamCat reach and its map chrome.
            _remove_layer("route")
            _remove_layer("scored")
            site_anchor.set(None)
            evidence_reach.set(None)

        def _begin_pick():
            _clear_anchor_state()
            snapped_point.set(None)
            delin.set(None)
            _delin_generation.set(None)
            measured_values.set({})
            _reset_scenarios()
            computed_for.set(None)
            current_fn.set(0)
            for key in ("marker", "ws", "reach"):
                _remove_layer(key)
            _lookup_request.clear()
            _lookup_progress.clear()
            _no_watershed.clear()
            engine_state.set({"status": "idle"})
            stage.set("")
            _set_lookup("snapping")

        def _start_lookup(lat, lon, hit):
            generation = _map_pick["generation"]
            _clear_anchor_state()
            _lookup_request.update(lat=lat, lon=lon, hit=tuple(hit), generation=generation)
            _lookup_progress[generation] = {"status": "finding", "attempt": 1}
            _set_lookup("finding", attempt=1)
            with reactive.isolate():
                v2_fc = flow_geojson()
            anchor_task(lat, lon, tuple(hit), v2_fc, generation)

        def _apply_snap(hit, *, click=None):
            """Pin the HR snap point, then find the StreamCat reach for it in
            the background (comid_anchor): the V2 line under the click, or the
            nearest StreamCat reach downstream of the HR snap point."""
            slat, slon, dist, nhdplusid = hit
            _clear_anchor_state()
            _place_pin(slat, slon)
            snapped_point.set((slat, slon, dist, nhdplusid))
            lat, lon = click if click and click[0] is not None else (slat, slon)
            _start_lookup(lat, lon, hit)

        def _apply_snap_result(res, *, from_coords=False):
            if res.get("hrStatus") not in (None, "failed"):
                _resume_if_answered()
            hit = res.get("hit")
            if hit and hit[2] <= SNAP_TOL_FT:
                _apply_snap(hit, click=(res.get("lat"), res.get("lon")))
                return
            _remove_layer("marker")
            snapped_point.set(None)
            if res.get("hrStatus") == "failed":
                # The HR service did not answer: not a miss (2026-09-23).
                _set_lookup("idle")
                _pick_outage()
                return
            _set_lookup("failed" if res.get("error") else "no_match",
                        detail=res.get("detail") or "No stream was found at this point.")
            if from_coords:
                _remove_layer("marker")
                snapped_point.set(None)
                ui.notification_show(
                    "No stream within 150 ft of those coordinates. Adjust them, or zoom in "
                    "and click a stream line.", type="warning", duration=6)
            else:
                ui.notification_show(_MISS_TEXT, type="warning", duration=6)

        @reactive.extended_task
        async def click_snap_task(lat: float, lon: float, generation: int) -> tuple[int, dict]:
            try:
                return generation, await anyio.to_thread.run_sync(
                    lambda: hr_site.snap_point(lat, lon))
            except Exception as exc:
                return generation, {"error": "snap_service_error", "detail": str(exc)}

        @reactive.effect
        def _apply_click_snap():
            try:
                generation, res = click_snap_task.result()
            except Exception:
                return
            if generation != _map_pick["generation"]:
                return
            _apply_snap_result(res)

        @reactive.extended_task
        async def coord_snap_task(lat: float, lon: float, generation: int) -> tuple[int, dict]:
            try:
                return generation, await anyio.to_thread.run_sync(
                    lambda: hr_site.snap_point(lat, lon))
            except Exception as exc:
                return generation, {"error": "snap_service_error", "detail": str(exc)}

        @reactive.effect
        def _apply_coord_snap():
            try:
                generation, res = coord_snap_task.result()
            except Exception:
                return
            if generation != _map_pick["generation"]:
                return
            _apply_snap_result(res, from_coords=True)

        # ---- the StreamCat reach for the point (comid_anchor), in the background ----
        @reactive.extended_task
        async def anchor_task(lat: float, lon: float, hr_hit: tuple, v2_fc,
                              generation: int) -> tuple[int, dict]:
            def run():
                def progress(event):
                    _lookup_progress[generation] = dict(event)
                try:
                    return comid_anchor.resolve(lat, lon, hr_hit, v2_fc=v2_fc, progress=progress)
                except Exception as exc:
                    return {"error": "snap_service_error", "detail": str(exc)}
            return generation, await anyio.to_thread.run_sync(run)

        @reactive.effect
        def _lookup_poll():
            state = source_lookup()
            if state.get("status") not in ("finding", "retrying"):
                return
            event = _lookup_progress.get(_map_pick["generation"], {})
            if event.get("status") in ("finding", "retrying"):
                _set_lookup(event["status"], attempt=event.get("attempt", 1))
            reactive.invalidate_later(0.25)

        def _retry_lookup():
            if source_lookup().get("status") not in ("failed", "no_match"):
                return
            request = dict(_lookup_request)
            if (request.get("generation") != _map_pick["generation"]
                    or not _valid_lookup_point(snapped_point())):
                return
            _map_pick["generation"] += 1
            if _delin_generation() == request["generation"]:
                _delin_generation.set(_map_pick["generation"])
            _no_watershed.clear()
            _start_lookup(request["lat"], request["lon"], request["hit"])

        @reactive.effect
        @reactive.event(input.retry_streamcat)
        def _retry_streamcat():
            _retry_lookup()

        @reactive.effect
        @reactive.event(input.retry_streamcat_ws)
        def _retry_streamcat_ws():
            _retry_lookup()

        def _draw_anchor(res: dict):
            """The StreamCat reach on the map: a glow under the V2 reach and, on
            a stream outside V2, the dashed route from the pin to it."""
            _remove_layer("route")
            _remove_layer("scored")
            anchor = res.get("anchor")
            if not anchor:
                site_anchor.set(None)
                evidence_reach.set(None)
                return
            site_anchor.set(anchor)
            evidence_reach.set(comid_anchor.legend_reach(anchor))
            feat = res.get("scoredFeature")
            if feat and feat.get("geometry"):
                _add_layer("scored", GeoJSON(
                    data={"type": "FeatureCollection", "features": [feat]},
                    style=SCORED_REACH_STYLE, name=LAYER_SCORED))
            seg = comid_anchor.route_segment(anchor)
            if seg:
                _add_layer("route", GeoJSON(data=seg, style=ROUTE_STYLE,
                                            name="Downstream reach"))
            if _layers.get("marker") is not None:
                _add_layer("marker", _layers["marker"])      # the point stays on top

        @reactive.effect
        def _anchor_done():
            try:
                generation, res = anchor_task.result()
            except Exception:
                return
            if generation != _map_pick["generation"]:
                return
            with reactive.isolate():
                anchor = res.get("anchor")
                cid = comid_anchor.comid(anchor)
                if not _valid_lookup_point(snapped_point()) or cid is None:
                    _clear_anchor_state()
                    _set_lookup("no_match" if res.get("error") in
                                (None, "no_stream_found", "no_streamcat_reach") else "failed",
                                detail=res.get("detail") or res.get("message") or "")
                    return
                _draw_anchor(res)
                _set_lookup("ready")
                d = delin()
                if d and _delin_generation() == generation:
                    delin.set(_with_anchor(d, generation))
                # Source geometry is optional and never delays the ready state.
                feat = network_display.feature_by_id(flow_geojson(), "comid", cid)
                if feat:
                    _draw_anchor({"anchor": anchor, "scoredFeature": feat})
                else:
                    scored_task(cid, generation)

        @reactive.extended_task
        async def scored_task(comid: int, generation: int) -> tuple[int, dict]:
            # The StreamCat reach's geometry for a restored session's glow.
            return generation, await anyio.to_thread.run_sync(
                lambda: {"comid": int(comid),
                         "feature": network_display.v2_reach_feature(int(comid))})

        @reactive.effect
        def _scored_done():
            try:
                generation, res = scored_task.result()
            except Exception:
                return
            if generation != _map_pick["generation"]:
                return
            with reactive.isolate():
                a = site_anchor()
                if not a or comid_anchor.comid(a) != res.get("comid") or not res.get("feature"):
                    return
                _draw_anchor({"anchor": a, "scoredFeature": res["feature"]})

        @reactive.effect
        @reactive.event(input.coords_entered)
        def _coords_entered():
            if current_step() != STEP_IDENTIFY:
                return
            ev = input.coords_entered() or {}
            lat, lon = ev.get("lat"), ev.get("lon")
            if lat is None or lon is None:
                return
            try:
                lat, lon = float(lat), float(lon)
            except (TypeError, ValueError):
                return
            if not (24.0 <= lat <= 50.0 and -125.0 <= lon <= -66.0):
                ui.notification_show("Coordinates must be within the continental United States.",
                                     type="warning", duration=5)
                return
            _map_pick["generation"] += 1
            _begin_pick()
            _MAP.center = (lat, lon); _MAP.zoom = 15
            coord_snap_task(lat, lon, _map_pick["generation"])

    # ---- address geocode ----
    @reactive.effect
    @reactive.event(input.find_address)
    def _geocode():
        hit = geocode_address(input.address())
        if hit and _HAS_MAP:
            _MAP.center = (hit[0], hit[1]); _MAP.zoom = 15
            ui.notification_show(f"Centered on {hit[0]:.4f}, {hit[1]:.4f}. Click a stream line.",
                                 duration=4)
        elif not hit:
            ui.notification_show("Place not found. Try a city, address, or stream name.",
                                 type="warning", duration=4)

    @reactive.effect
    @reactive.event(input.address_pick)
    def _geocode_pick():
        if not _HAS_MAP:
            return
        pick = input.address_pick() or {}
        lat, lon = pick.get("lat"), pick.get("lon")
        if lat is None or lon is None:
            return
        _MAP.center = (float(lat), float(lon)); _MAP.zoom = 15
        where = pick.get("label") or f"{float(lat):.4f}, {float(lon):.4f}"
        ui.notification_show(f"Centered on {where}. Click a stream line.", duration=4)

    @reactive.effect
    def _toggle_delineate():
        ui.update_action_button("delineate", disabled=not _source_ready() or _engine_running())

    # ---- the STAF site engine: the HR reach watershed and the reach, every site ----
    @reactive.extended_task
    async def engine_task(lat: float, lon: float, reach_ft: float, generation: int) -> dict:
        def _cb(event):
            if generation != _map_pick["generation"]:
                return
            for k in ("stage", "reaches", "hops", "family", "batch", "batches"):
                if k in event:
                    _engine_prog[k] = event[k]
        try:
            rec = await anyio.to_thread.run_sync(
                lambda: engine_prefill.run_engine(lat, lon, reach_length_ft=reach_ft, progress=_cb))
        except Exception as exc:
            rec = {"status": "failed", "reason": str(exc)}
        return {"record": rec, "lat": lat, "lon": lon, "reach_ft": reach_ft,
                "generation": generation}

    def _launch_engine(lat, lon, reach_ft):
        if not _source_ready() or _engine_running():
            return
        if not engine_prefill.site_engine_available():
            engine_state.set({"status": "unavailable",
                              "reason": "the STAF site engine is not available in this deployment"})
            ui.notification_show("The STAF site engine is not available in this deployment.",
                                 type="error", duration=8)
            return
        for k in _engine_prog:
            _engine_prog[k] = None
        engine_state.set({"status": "running"})
        stage.set(_engine_progress_text({}))
        _engine_generation["value"] = _map_pick["generation"]
        engine_task(lat, lon, reach_ft, _map_pick["generation"])

    @reactive.effect
    def _engine_poll():
        if not _engine_running():
            ui.notification_remove("engine")      # never a stale progress toast
            return
        reactive.invalidate_later(1.0)
        stage.set(_engine_progress_text(_engine_prog))    # the busy row, no toast

    def _draw_delineation(res) -> bool:
        try:
            _remove_layer("ws"); _remove_layer("reach")
            if res.get("watershed_geojson"):
                _add_layer("ws", GeoJSON(data=delineation.display_simplify(res["watershed_geojson"]),
                                         style=WATERSHED_STYLE, name="Watershed"))
            if res.get("reach_geojson"):
                _add_layer("reach", GeoJSON(data=res["reach_geojson"], style=REACH_STYLE,
                                            name="Assessment reach"))
            if _layers.get("marker") is not None:
                _add_layer("marker", _layers["marker"])      # the point stays on top
            d = res.get("delineation") or {}
            if _HAS_MAP:
                bounds = delineation.geojson_bounds(res.get("watershed_geojson"),
                                                    res.get("reach_geojson"))
                if bounds:
                    _MAP.fit_bounds(bounds)
                elif d.get("snapped_lat") is not None:
                    _MAP.center = (d["snapped_lat"], d["snapped_lon"])
        except Exception as exc:  # noqa: BLE001
            ui.notification_show(f"Could not draw the basin on the map: {exc}", type="error", duration=8)
            return False
        return True

    @reactive.effect
    @reactive.event(input.delineate)
    def _start_delineate():
        if not _source_ready():
            ui.notification_show("Finish the StreamCat lookup before delineating.",
                                 type="warning", duration=4)
            return
        pt = snapped_point()
        lat, lon = pt[0], pt[1]
        # Every site: the STAF site engine computes the HR reach watershed and
        # the assessment reach (2026-09-07) at the typed length. There is no
        # basin to look up.
        _launch_engine(lat, lon, float(input.reach_ft() or DEFAULT_REACH_FT))

    def _with_anchor(d, generation=None):
        """Attach a source only to the current site's result; canonicalize its COMID."""
        with reactive.isolate():
            a = site_anchor()
            ready = _source_ready()
            result_generation = _delin_generation() if generation is None else generation
        if not d or not ready or result_generation != _map_pick["generation"]:
            return d
        cid = comid_anchor.comid(a)
        if (d.get("siteAnchor") == a and (d.get("ctx_inputs") or {}).get("comid") == cid
                and (d.get("delineation") or {}).get("comid") == cid):
            return d
        out = dict(d)
        out["siteAnchor"] = a
        ci = dict(out.get("ctx_inputs") or {})
        ci["siteAnchor"] = a
        ci["comid"] = cid
        out["ctx_inputs"] = ci
        dl = dict(out.get("delineation") or {})
        dl["comid"] = cid
        out["delineation"] = dl
        return out

    @reactive.effect
    def _engine_done():
        st = engine_task.status()
        if st in ("initial", "running"):
            return
        try:
            res = engine_task.result()
        except Exception:  # task converts failures to a generation-tagged result
            return
        if res.get("generation") != _map_pick["generation"] or not _source_ready():
            return
        ui.notification_remove("engine")
        stage.set("")
        rec = res.get("record") or {}
        status = rec.get("status") or "failed"
        state = {"status": status, "reason": rec.get("reason"),
                 "record": engine_prefill.strip_geometry(rec) if status == "ok" else None}
        engine_state.set(state)
        if status != "ok":
            _offer_no_watershed(state, res)
            return
        out = _with_anchor(pipeline.delineate_from_engine(rec, res["lat"], res["lon"],
                                                          res["reach_ft"]), res["generation"])
        if not _draw_delineation(out):
            return
        delin.set(out)
        _delin_generation.set(res["generation"])
        current_step.set(STEP_BASIN)

    def _offer_no_watershed(state: dict, res: dict):
        """The engine failed or refused. With a StreamCat reach the assessor can
        continue without a watershed polygon: watershed values then come from
        the StreamCat lookup engine, labeled with the reach they describe.
        Without one the site stays on Identify so Delineate can retry."""
        if res.get("generation") != _map_pick["generation"] or not _source_ready():
            return
        reason = _engine_reason_text(state.get("reason") or state.get("status"))
        with reactive.isolate():
            anchor = site_anchor()
            pt = snapped_point()
        if comid_anchor.comid(anchor) is None:
            ui.notification_show(
                "The STAF site engine could not compute the HR reach watershed "
                f"({reason}), and no StreamCat reach is known for this point. Delineate "
                "again to retry, or pick a point farther downstream.",
                type="warning", duration=12)
            return
        _no_watershed.clear()
        _no_watershed.update({"anchor": anchor, "hr_hit": pt, "lat": res.get("lat"),
                              "lon": res.get("lon"), "reach_ft": res.get("reach_ft"),
                              "engine": state, "generation": _map_pick["generation"]})
        _cancel_report()
        ui.modal_show(ui.modal(
            ui.markdown(
                "The STAF site engine could not compute the HR reach watershed for this "
                f"stream ({reason}).\n\n"
                "You can continue with the StreamCat lookup engine: the watershed values "
                f"then describe the NHDPlus V2 basin of {comid_anchor.reach_text(anchor)}, "
                "every such value says so, and no watershed is drawn. Or Delineate again "
                "to retry."),
            title="Watershed not available",
            footer=ui.TagList(ui.modal_button("Cancel"),
                              ui.input_action_button("use_streamcat",
                                                     "Continue with StreamCat values",
                                                     class_="btn-primary")),
            easy_close=True))

    @reactive.effect
    @reactive.event(input.use_streamcat)
    def _use_streamcat():
        ui.modal_remove()
        if not _no_watershed:
            return
        o = dict(_no_watershed)
        _no_watershed.clear()
        if (o.get("generation") != _map_pick["generation"] or not _source_ready()
                or comid_anchor.comid(o.get("anchor")) != comid_anchor.comid(site_anchor())):
            return
        out = pipeline.delineate_without_watershed(o["anchor"], o["lat"], o["lon"],
                                                   o["hr_hit"], o["reach_ft"], o["engine"])
        if not _draw_delineation(out):
            return
        delin.set(out)
        _delin_generation.set(o["generation"])
        current_step.set(STEP_BASIN)

    # ---- step navigation ----
    @reactive.effect
    def _toggle_continue():
        if current_step() == STEP_BASIN:
            ui.update_action_button(
                "to_measure", disabled=not _current_delineation() or not _source_ready(delin()))

    @reactive.effect
    @reactive.event(input.to_measure)
    def _go_measure():
        if not _current_delineation():
            ui.notification_show("Delineate the current point before continuing.",
                                 type="warning", duration=4)
            return
        if not _source_ready(delin()):
            ui.notification_show("Complete the StreamCat lookup before continuing.",
                                 type="warning", duration=4)
            return
        if loaded_assessment() is None:
            ui.notification_show(
                "No assessment covers this point, so there is nothing to score."
                if not _covering_here() else "Choose an assessment first.",
                type="warning", duration=4)
            return
        current_fn.set(0)
        current_step.set(STEP_MEASURE)

    def _has(step_target):
        if step_target == STEP_IDENTIFY:
            return True
        if not _current_delineation():
            return False
        if step_target in (STEP_MEASURE, STEP_REPORT) and loaded_assessment() is None:
            return False
        return True

    @reactive.effect
    @reactive.event(input.step_nav)
    def _stepper_nav():
        """One handler for both steppers; www/measure.js posts the target on a data-step
        click or an Enter/Space keypress."""
        target = (input.step_nav() or {}).get("key")
        if target not in dict(STEP_LABELS):
            return
        if target != STEP_REPORT:
            _cancel_report()
        # _has reads delin() and loaded_assessment(); isolate them or this effect takes
        # them as dependencies and re-runs on every delineation.
        with reactive.isolate():
            allowed = _has(target)
        if allowed:
            if target == STEP_REPORT:
                _request_report()
            else:
                current_step.set(target)
        else:
            ui.notification_show("Finish the earlier steps first.", type="message", duration=2)

    def _do_reset():
        _map_pick["generation"] += 1
        for k in ("ws", "reach", "marker", "route", "scored"):
            _remove_layer(k)
        site_anchor.set(None); evidence_reach.set(None); _no_watershed.clear()
        snapped_point.set(None); delin.set(None); stage.set("")
        _lookup_request.clear(); _lookup_progress.clear()
        _delin_generation.set(None)
        _set_lookup("idle")
        engine_state.set({"status": "idle"})
        loaded_assessment.set(None); measured_values.set({}); current_fn.set(0)
        _reset_scenarios()
        # Basin adopts only when nothing is chosen, so a stale ref here would stop the
        # next delineation from ever resolving one.
        selected_ref.set(None); covering_cache.set([])
        computed_for.set(None)
        # The map keeps its view and the coordinate inputs keep their values
        # (SFARI's Clear, 2026-09-07): the next pick is usually nearby.
        current_step.set(STEP_IDENTIFY)
        try:
            ui.modal_remove()
        except Exception:  # noqa: BLE001
            pass

    @reactive.effect
    @reactive.event(input.clear_basin)
    def _clear_basin():
        _do_reset()

    @reactive.effect
    @reactive.event(input.nav_new)
    def _new_assessment():
        _cancel_report()
        has_state = delin() is not None or bool(measured_values()) or loaded_assessment() is not None
        if not has_state:
            _do_reset(); return
        ui.modal_show(staf_web.new_dialog("the delineation, the chosen assessment and every measured value"))

    @reactive.effect
    @reactive.event(input.confirm_new)
    def _confirm_new():
        _do_reset()

    @reactive.effect
    @reactive.event(input.nav_about)
    def _about():
        _cancel_report()
        ui.modal_show(staf_web.info_dialog(
            "About DEEP",
            "**DEEP**, Detailed Evaluation of Ecosystem Processes.\n\n"
            "The detailed tier of the Stream Tiered Assessment Framework. From a clicked point "
            "DEEP delineates the upstream watershed and an assessment reach, loads a detailed "
            "assessment definition (a selection of metrics per function, each with a published "
            "reference curve and the reference tier it was drawn at), and turns your measured "
            "metric values into function scores that roll up to Physical / Chemical / Biological "
            "outcome sub-indices and an Ecosystem Condition Index. Assessments are built in the "
            "companion StreamCurves builder, and each is labeled with its status:\n\n"
            + STATUS_ABOUT + "\n\n"
            "Two watershed engines answer the desktop metrics. The STAF site engine "
            "computes the HR reach watershed: the drainage area of the high-resolution "
            "NHD reach the point snaps to, built from NHDPlus HR catchments and checked "
            "against the reach's published drainage area. The reach, not the point, is "
            "the outlet. The StreamCat lookup engine answers by NHDPlus V2 COMID for the "
            "curves fitted on its predictors. The report records which engine produced each "
            "value, and an engine value never scores against a StreamCat-fitted curve while "
            "the pairing mode refuses it. On a stream outside V2 that COMID is the nearest "
            "StreamCat reach downstream, named with the routed distance and the "
            "drainage-area ratio in the report."))

    @reactive.effect
    @reactive.event(input.nav_help)
    def _help():
        _cancel_report()
        ui.modal_show(staf_web.info_dialog(
            "How to use DEEP",
            "1. **Identify**: zoom in and click any stream, or type coordinates, or "
            "search a place. Streams use one solid blue style. **StreamCat coverage** "
            "in the Layers menu starts off; enabling it shows StreamCat reaches in "
            "blue, other streams in cyan, and the selected source reach and downstream "
            "connector. It changes only the display. Zoomed out, the shaded regions are "
            "DEEP's assessments, colored by status (gray Draft, amber Preliminary, blue "
            "Final): hover one for its name, click it to zoom in, or find one "
            "in the **Assessment regions** list. Draft regions stay hidden until you turn on "
            "**Draft** in the map's legend. Every click "
            "snaps to the high-resolution NHD. Wait for the StreamCat lookup to finish "
            "before clicking **Delineate**. Temporary failures are retried up to three "
            "times after waits of 5, 10, and 15 seconds. If the lookup fails, the point stays on the map; "
            "use **Retry StreamCat lookup** or choose another stream. Set the reach length. "
            "The STAF site engine computes the HR reach watershed and "
            "the assessment reach, usually in under a minute and up to about five "
            "minutes on a large basin.\n"
            "2. **Basin**: review the watershed and reach. The published assessment "
            "whose area of applicability covers your site is resolved here (Final before "
            "Preliminary before Draft); use **Change** when more than one applies. A Draft is "
            "resolved only while Draft is on in the legend, and otherwise **Use the Draft** "
            "offers it. DEEP asks you to accept a Draft before it uses one, once per visit.\n"
            "3. **Assessment**: enter each metric's measured value; the reference curve converts "
            "it to an index and the function and outcome scores update live. Metrics DEEP can "
            "answer from desktop data fill in on their own, marked **Desktop**, and stay "
            "editable. Hover a metric's **i** for how to measure it. The buttons under each "
            "metric open its **Scoring** curve, a **Note** and **Photos**; **N/A** marks it not "
            "applicable at the site. **Get Forms** lists "
            "every metric with its method and the data behind each desktop value.\n"
            "4. **Report**: the assessment stays visible while the report map is prepared. "
            "The completed report opens in a popup; closing it returns to the same screen. "
            "Review and export the detailed assessment.\n\n"
            "Address search uses OpenStreetMap data (Photon and Nominatim)."))

    # ---- left pane ----
    @render.ui
    def leftpane():
        step = current_step()
        if step == STEP_IDENTIFY:
            with reactive.isolate():
                picked = _source_ready()
            body = ui.TagList(
                ui.div("Zoom in and click a stream, search a place, or enter coordinates.",
                       class_="easi-instr"),
                ui.input_text("address", "Address, place, or stream",
                              placeholder="e.g. Asheville, NC  ·  Mud Creek"),
                ui.input_action_button("find_address", "Find on map",
                                       class_="btn-outline-secondary btn-sm"),
                ui.hr(),
                ui.input_numeric("lat", "Latitude", value=None, min=24.0, max=50.0, step=0.0001),
                ui.input_numeric("lon", "Longitude", value=None, min=-125.0, max=-66.0, step=0.0001),
                ui.input_numeric("reach_ft", "Assessment reach (ft)", value=int(DEFAULT_REACH_FT),
                                 min=100, max=5280, step=100),
                ui.output_ui("snap_status"),
                ui.output_ui("streamcat_lookup_status"),
                ui.div(ui.input_action_button("delineate", "Delineate Basin and Reach",
                                              class_="btn-primary", disabled=not picked),
                       class_="easi-pane-actions"),
                ui.output_text("busy_text").add_class("easi-busy-text"),
            )
        elif step == STEP_BASIN:
            # Seed new controls without rebuilding them when lookup readiness changes;
            # the updater preserves the action button's existing click count.
            with reactive.isolate():
                can_continue = _current_delineation() and _source_ready(delin())
            body = ui.TagList(
                ui.output_ui("basin_card"),
                ui.output_ui("assess_pane"),
                ui.output_ui("streamcat_lookup_status"),
                ui.div(ui.input_action_button("clear_basin", "Clear", class_="btn-outline-secondary"),
                       ui.input_action_button("to_measure", "Continue", class_="btn-primary",
                                              disabled=not can_continue),
                       class_="easi-pane-actions"))
        else:  # assess / measure / report -> full-width worksheet replaces the left pane
            return None
        head_label = dict(STEP_LABELS).get(step, "DEEP")
        return ui.TagList(
            ui.div(f"DEEP · {head_label}", class_="easi-pane-head"),
            ui.div(_stepper(step), body, class_="easi-pane-body"),
        )

    def _streamcat_lookup_ui(retry_id):
        state = source_lookup()
        status = state.get("status")
        if status in ("idle", "ready"):
            return None
        text = {
            "snapping": "Finding the stream…",
            "finding": "Finding the nearest StreamCat reach…",
            "retrying": f"Retrying StreamCat lookup ({max(1, min(3, int(state.get('attempt') or 2) - 1))} of 3)…",
            "failed": "Could not reach the StreamCat routing service. Retry the lookup to continue.",
            "no_match": "No StreamCat reach was found downstream. Retry the lookup or choose another stream.",
        }.get(status, "")
        can_retry = status in ("failed", "no_match") and _valid_lookup_point(snapped_point())
        if status == "failed" and any(hint in str(state.get("detail") or "").lower()
                                      for hint in ("unexpected response shape", "invalid json response")):
            text = "The StreamCat routing service returned an invalid response. Retry the lookup to continue."
        if status in ("failed", "no_match") and not can_retry:
            text = "No stream point is available. Choose a stream on the map to continue."
        spinner = (ui.span(class_="easi-spinner easi-lookup-spinner", **{"aria-hidden": "true"})
                   if status in ("snapping", "finding", "retrying") else None)
        return ui.div(
            ui.p(spinner, text, class_="easi-snap-note"),
            ui.input_action_button(retry_id, "Retry StreamCat lookup",
                                   class_="btn-outline-secondary btn-sm") if can_retry else None,
            {"role": "status", "aria-live": "polite"},
        )

    @render.ui
    def streamcat_lookup_status():
        return _streamcat_lookup_ui("retry_streamcat")

    @render.ui
    def streamcat_lookup_status_ws():
        return _streamcat_lookup_ui("retry_streamcat_ws")

    @render.ui
    def snap_status():
        pt = snapped_point()
        if not pt:
            return ui.p("No point yet.", class_="easi-snap-note")
        lines = [
            ui.p(f"✓ Snapped to a stream ({pt[2]:.0f} ft away).", class_="easi-snap-note ok")]
        reach_line = comid_anchor.snap_line(site_anchor())
        if reach_line:
            lines.append(ui.p(reach_line, class_="easi-snap-note"))
        return ui.div(*lines, {"role": "status", "aria-live": "polite"})

    @render.ui
    def basin_card():
        d_all = delin() or {}
        d = d_all.get("delineation") or {}
        if not d:
            return None

        def row(label, val):
            return ui.div(ui.span(label), ui.tags.b(str(val)), class_="b-row")
        # Keep the basin summary focused on its area, reach length, and identifiers.
        rows = [row("Drainage area", _fmt_km2(d.get("drainage_area_sqkm"))),
                row("Reach length", _fmt_ft(d.get("reach_length_ft")))]
        if d.get("nhdplus_id") is not None:
            rows.append(row("NHDPlusID", d.get("nhdplus_id")))
        source = d_all.get("siteAnchor") or site_anchor() or comid_anchor.synthetic(d.get("comid"))
        source_text = (comid_anchor.reach_text(source) if comid_anchor.comid(source) is not None else
                       {"finding": "Looking up…", "snapping": "Looking up…", "retrying": "Retrying lookup…",
                        "failed": "Lookup failed", "no_match": "No downstream match"}.get(
                            source_lookup().get("status"), "Not resolved"))
        rows.append(row("StreamCat reach", source_text))
        return ui.div(
            ui.h5(d.get("gnis_name") or "(unnamed reach)"),
            *rows,
            ui.output_ui("engine_line"),
            class_="easi-basin-card",
        )

    @render.ui
    def engine_line():
        running = _engine_running()
        if running:
            reactive.invalidate_later(1.0)
        return _engine_line_ui(engine_state(), running, _engine_prog)

    @render.ui
    def engine_line_ws():
        if current_step() not in (STEP_MEASURE, STEP_REPORT):
            return None
        running = _engine_running()
        if running:
            reactive.invalidate_later(1.0)
        return _engine_line_ui(engine_state(), running, _engine_prog)

    @render.text
    def busy_text():
        s = stage()
        running = _engine_running()
        return s if (s and running) else ""

    @render.ui
    def readout():
        # The map is the workspace only on Identify/Basin; on the worksheet steps the
        # overlay covers it, so hide the zoom/lat-lon readout there (it would poke over
        # the worksheet's bottom-left corner otherwise).
        if not _HAS_MAP or current_step() in (STEP_MEASURE, STEP_REPORT):
            return None
        z, c = _view()
        if not c:
            return ui.div("Zoom in and click a stream", class_="easi-readout")
        return ui.div(f"Zoom {int(z)}  ·  Lat {float(c[0]):.4f}, Lon {float(c[1]):.4f}",
                      class_="easi-readout")

    @render.ui
    def flow_loading():
        if not _HAS_MAP or current_step() != STEP_IDENTIFY:
            return None
        z, _c = _view()
        fetching = streams_task.status() == "running"
        if z is None or z < FLOW_ZOOM or not fetching:
            return None
        return ui.div(ui.div(class_="easi-spinner"), ui.span("Loading streams…"),
                      class_="easi-flow-loading")

    @render.ui
    def zoom_cue():
        # out too far for streams on Identify: the cue over the map says to zoom in, and a
        # click out there pulses it (_handle_click)
        shown = _HAS_MAP and current_step() == STEP_IDENTIFY and not zoomed_in()
        return _zoom_cue.render(shown, zoom_nudge())

    @render.ui
    def cursor_style():
        z, _c = _view()
        picking = current_step() == STEP_IDENTIFY and z is not None and z >= FLOW_ZOOM
        if not picking:
            return None
        # scoped to DEEP's body: in the STAF app the other tools' maps share the page
        return ui.tags.style(
            '.easi-shell[data-staf-tool="deep"] .easi-map-wrap .leaflet-grab{cursor:crosshair !important;}'
            '.easi-shell[data-staf-tool="deep"] .easi-map-wrap .leaflet-container.leaflet-dragging,'
            '.easi-shell[data-staf-tool="deep"] .easi-map-wrap .leaflet-container.leaflet-dragging .leaflet-grab'
            "{cursor:grabbing !important;}")

    @render.ui
    def stream_legend():
        # Reads the zoom flag, the fetch mode, and the reach, never the view
        # itself, so a pan does not re-render it.
        if not _HAS_MAP:
            return None
        glow, route = source_geometry()
        return _legend_ui(current_step(), zoomed_in(), streams_mode(), evidence_reach(),
                          comid_anchor.is_routed(site_anchor()), coverage=coverage_enabled(),
                          streams_visible=streams_visible(), source_visible=glow,
                          route_visible=route,
                          unavailable=(streams_down()
                                       and streams_mode() in ("hr-unavailable", "hr-partial")),
                          regions=region_statuses())

    # ======================================================================= #
    # Assessment resolution (Basin step)
    # ======================================================================= #
    # covering_refs() groups the eligible versions per covering assessment id and sorts
    # Final before Preliminary before Draft, so the first entry is the one to adopt. The card
    # grid is unchanged, it just lives behind "Change" now.
    _MAX_ASSESS_CARDS = 16

    @reactive.calc
    def _covering_here():
        """Assessments whose area of applicability contains this site's point.

        Reactive on the point deliberately. The old Region step re-read this only because
        the step changed; with the step gone nothing else would trigger it, so an isolated
        read would go stale the moment a second point was delineated.
        """
        pt = snapped_point()
        dd = (delin() or {}).get("delineation") or {}
        lat = pt[0] if pt else dd.get("snapped_lat")
        lon = pt[1] if pt else dd.get("snapped_lon")
        if lat is None or lon is None:
            return []
        return assessments.covering_refs(lat, lon, require_polygon=True)

    @reactive.effect
    def _resolve_assessment():
        """Adopt an assessment as soon as there is a basin for it to apply to. A Draft is
        adopted only while Draft is on in the legend, and asked about once per site: after
        a Cancel, Basin offers Use the Draft instead of asking again."""
        if not _current_delineation():
            return
        covering = _covering_here()
        with reactive.isolate():
            ref = _ref_to_adopt(selected_ref(), covering, drafts=drafts_shown())
            site = _map_pick["generation"]
        if not ref:
            return
        draft = any(e.get("defaultRef") == ref and _entry_lifecycle(e) == "draft"
                    for e in covering)
        if draft and not _draft["accepted"]:
            if _draft["asked"] == site:
                return
            _draft["asked"] = site
        _load_ref_into_state(ref, quiet=True)

    @render.ui
    def assess_pane():
        if current_step() != STEP_BASIN or delin() is None:
            return None
        covering = _covering_here()
        la = loaded_assessment()
        if la is None:
            drafts = [e for e in covering if _entry_lifecycle(e) == "draft"]
            if drafts and len(drafts) == len(covering):
                return _draft_pending_block(drafts[0], several=len(drafts) > 1)
            return _no_assessment_block(has_candidates=bool(covering))
        return _assessment_pane_block(
            la, selected_ref(),
            can_change=(len(covering) > 1
                        or sum(len(entry["refs"]) for entry in covering) > 1),
            # An assessment outlives the point it was loaded for: a ?assessment= link or
            # a restored session can name a region this site is not in. Compared by id,
            # not by ref, because every version of an assessment shares one region.
            covers_site=any(e["assessmentId"] == la.assessment_id for e in covering))

    def _assess_cards_ui(covering):
        """One card per covering assessment, each with its own version chooser."""
        sel = selected_ref()
        cards = []
        for i, entry in enumerate(covering[:_MAX_ASSESS_CARDS]):
            refs = entry["refs"]
            ver_by_ref = entry["versionByRef"]
            life_by_ref = entry["lifecycleByRef"]
            ver_choices = {
                ref: (f'v{ver_by_ref.get(ref)} '
                      f'({session.status_label(life_by_ref.get(ref, "preliminary"))})')
                for ref in refs
            }
            default_life = life_by_ref.get(entry["defaultRef"], "preliminary")
            tier_by_ref = entry.get("referenceTierByRef") or {}
            default_tier = _tier_label(tier_by_ref.get(entry["defaultRef"]))
            is_sel = sel is not None and sel in refs
            pick_label = "✓ Selected" if is_sel else "Select this assessment"
            pick_cls = "btn btn-sm btn-primary" if is_sel else "btn btn-sm btn-outline-primary"
            cards.append(ui.div(
                ui.div(
                    ui.span(entry["assessmentName"], class_="deep-card-name"),
                    _status_pill(default_life),
                    class_="deep-card-head"),
                ui.div(entry.get("regionName") or "", class_="deep-card-region"),
                (ui.div(ui.span("Reference tier", class_="deep-card-verlabel"),
                        ui.span(" " + default_tier, class_="deep-card-tier"),
                        class_="deep-card-tierrow")
                 if default_tier else None),
                ui.div(
                    ui.span("Version", class_="deep-card-verlabel"),
                    ui.input_select(f"assess_ver_{i}", None, choices=ver_choices,
                                    selected=entry["defaultRef"], width="200px"),
                    class_="deep-card-verrow"),
                ui.input_action_button(f"assess_pick_{i}", pick_label, class_=pick_cls),
                class_="deep-assess-card is-selected" if is_sel else "deep-assess-card"))
        return ui.div(*cards, class_="deep-assess-cards")

    @reactive.effect
    @reactive.event(input.change_assessment)
    def _change_assessment():
        _cancel_report()
        covering = _covering_here()
        # The pick handlers index into this positionally, so snapshot exactly the list
        # the modal is about to render.
        covering_cache.set(covering)
        body = (_assess_cards_ui(covering) if covering
                else ui.p("No assessment covers this point."))
        ui.modal_show(ui.modal(body, title="Choose a detailed assessment", size="l",
                               easy_close=True, footer=ui.modal_button("Cancel")))

    def _load_ref_into_state(ref: str, *, quiet: bool = False) -> bool:
        """Put ``ref`` in use. A Draft waits for its notice: False then (the notice is showing),
        and when the load failed."""
        try:
            la = assessments.load_ref(ref)
        except Exception as exc:  # noqa: BLE001
            ui.notification_show(f"Could not load assessment: {exc}", type="error", duration=6)
            return False

        def _adopt():
            loaded_assessment.set(la)
            selected_ref.set(ref)
            measured_values.set({})
            _reset_scenarios()
            current_fn.set(0)
            if not quiet:
                ui.notification_show(f"Selected {la.assessment_name}.", type="message", duration=3)
        return _through_draft_notice(la.raw, _adopt)

    @reactive.effect
    @reactive.event(input.use_draft)
    def _use_draft():
        """Basin's Use the Draft: the Draft that covers the site, through the notice."""
        _cancel_report()
        drafts = [e for e in _covering_here() if _entry_lifecycle(e) == "draft"]
        if drafts and drafts[0].get("defaultRef"):
            _load_ref_into_state(drafts[0]["defaultRef"])

    def _make_pick_handler(idx: int):
        @reactive.effect
        @reactive.event(input[f"assess_pick_{idx}"])
        def _pick():
            covering = covering_cache()
            if idx >= len(covering):
                return
            entry = covering[idx]
            try:
                ref = input[f"assess_ver_{idx}"]()
            except Exception:  # noqa: BLE001
                ref = entry["defaultRef"]
            if _load_ref_into_state(ref or entry["defaultRef"]):
                ui.modal_remove()

    for _i in range(_MAX_ASSESS_CARDS):
        _make_pick_handler(_i)

    # ======================================================================= #
    # Measure worksheet + live rollup + report
    # ======================================================================= #
    def _fns():
        la = loaded_assessment()
        return la.metrics_by_function if la is not None else []

    def _walk_fns():
        """Every STAF function, in framework order, scoring blocks first.

        A function this assessment cannot score used to be absent from the walk
        entirely, so a reader met four fewer steps and had to infer why. It is now
        a step of its own that says so. `_fns` stays the scoring list, because the
        entry progress bar counts what a field crew can actually fill in.
        """
        la = loaded_assessment()
        if la is None:
            return []
        # Framework order, not scoring blocks then leftovers: appending them put a
        # second PHYSICOCHEMISTRY heading at the bottom of the rail, and a gap reads
        # as a gap only when it sits where the function belongs.
        scored_blocks = {fn.get("functionId"): fn for fn in la.metrics_by_function}
        gaps = {f["functionId"]: f for f in reference_support.unassessed_functions(la)}
        blocks = []
        for f in config.functions():
            fid = f.get("id")
            if fid in scored_blocks:
                blocks.append(scored_blocks[fid])
            elif fid in gaps:
                g = gaps[fid]
                blocks.append({"functionId": fid, "functionName": g["functionName"],
                               "discipline": g.get("discipline", ""), "metrics": [],
                               "unassessed": g})
        # Anything the bundle carries that the framework does not (an older or
        # adapted bundle) keeps its place at the end rather than vanishing.
        known = {b["functionId"] for b in blocks}
        blocks.extend(fn for fn in la.metrics_by_function
                      if fn.get("functionId") not in known)
        return blocks

    @reactive.effect
    @reactive.event(input.measure_set)
    def _on_measure_set():
        ev = input.measure_set() or {}
        mid = ev.get("mid")
        if not mid:
            return
        raw = ev.get("value")
        try:
            val = float(raw) if raw not in (None, "") else None
        except (TypeError, ValueError):
            val = None
        mvs = dict(measured_values()); cur = dict(mvs.get(mid, {}))
        cur["value"] = val; cur["origin"] = "field"
        mvs[mid] = cur; measured_values.set(mvs)

    @reactive.effect
    @reactive.event(input.measure_na)
    def _on_measure_na():
        ev = input.measure_na() or {}
        mid = ev.get("mid")
        if not mid:
            return
        mvs = dict(measured_values()); cur = dict(mvs.get(mid, {}))
        cur["na"] = bool(ev.get("na"))
        mvs[mid] = cur; measured_values.set(mvs)

    @reactive.effect
    @reactive.event(input.measure_note)
    def _on_measure_note():
        ev = input.measure_note() or {}
        mid = ev.get("mid")
        if not mid:
            return
        mvs = dict(measured_values()); cur = dict(mvs.get(mid, {}))
        cur["note"] = ev.get("note", "")
        mvs[mid] = cur; measured_values.set(mvs)

    @reactive.effect
    @reactive.event(input.measure_stratum)
    def _on_measure_stratum():
        ev = input.measure_stratum() or {}
        mid = ev.get("mid")
        if not mid:
            return
        mvs = dict(measured_values()); cur = dict(mvs.get(mid, {}))
        cur["stratum"] = ev.get("stratum")
        cur["stratumAuto"] = False               # the assessor's choice stands from here on
        mvs[mid] = cur
        measured_values.set(mvs)
        compute_nonce.set(compute_nonce() + 1)   # re-render the panel with the chosen curve

    @reactive.effect
    def _seed_auto_strata():
        """Preselect each stratified metric's curve set from the delineated
        reach (its NHDPlus slope or drainage area, the variables the builder
        classed the reference stations on). Written into the measured-value
        state, so the worksheet, the live score, the report and a saved session
        all read one choice. A choice the assessor made is never replaced."""
        la = loaded_assessment(); d = delin()
        if la is None or d is None:
            return
        auto = reference_support.auto_strata(la, d)
        if not auto:
            return
        with reactive.isolate():
            mvs = dict(measured_values())
        changed = False
        for mid, label in auto.items():
            cur = dict(mvs.get(mid) or {})
            if cur.get("stratumAuto") is False:
                continue
            if cur.get("stratum") != label or cur.get("stratumAuto") is not True:
                cur["stratum"], cur["stratumAuto"] = label, True
                mvs[mid] = cur
                changed = True
        if changed:
            measured_values.set(mvs)
            with reactive.isolate():
                compute_nonce.set(compute_nonce() + 1)

        def _seed(mv):
            seeded = False
            for mid, label in auto.items():
                cur = dict(mv.get(mid) or {})
                if cur.get("stratumAuto") is False:
                    continue
                if cur.get("stratum") != label or cur.get("stratumAuto") is not True:
                    cur["stratum"], cur["stratumAuto"] = label, True
                    mv[mid] = cur
                    seeded = True
            return seeded
        with reactive.isolate():
            _merge_into_stored(_seed)

    @reactive.effect
    @reactive.event(input.metric_photo_add)
    def _on_photo_add():
        ev = input.metric_photo_add() or {}
        mid, pid, uri = ev.get("mid"), ev.get("id"), ev.get("uri")
        if not mid or not pid or not uri:
            return
        mvs = dict(measured_values()); cur = dict(mvs.get(mid, {}))
        photos = list(cur.get("photos", []))
        if len(photos) < 6 and not any(p.get("id") == pid for p in photos):
            photos.append({"id": pid, "uri": uri})
        cur["photos"] = photos
        mvs[mid] = cur; measured_values.set(mvs)

    @reactive.effect
    @reactive.event(input.metric_photo_remove)
    def _on_photo_remove():
        ev = input.metric_photo_remove() or {}
        mid, pid = ev.get("mid"), ev.get("id")
        if not mid or not pid:
            return
        mvs = dict(measured_values()); cur = dict(mvs.get(mid, {}))
        cur["photos"] = [p for p in cur.get("photos", []) if p.get("id") != pid]
        mvs[mid] = cur; measured_values.set(mvs)

    @reactive.effect
    @reactive.event(input.nav_move)
    def _nav_move():
        _cancel_report()
        d = int((input.nav_move() or {}).get("d", 0) or 0)
        n = len(_walk_fns())
        if n:
            current_fn.set(max(0, min(n - 1, current_fn() + d)))

    @reactive.effect
    @reactive.event(input.nav_jump)
    def _nav_jump():
        _cancel_report()
        i = (input.nav_jump() or {}).get("i")
        n = len(_walk_fns())
        if i is not None and n:
            current_fn.set(max(0, min(n - 1, int(i))))

    @reactive.calc
    def scored():
        la = loaded_assessment()
        if la is None:
            return scoring.score_assessment({}), {}
        return curves.score_site(la, measure.measured_from_state(measured_values()))

    # ---- desktop auto-compute (Phase 3): prefill the computable metrics ----
    @reactive.extended_task
    async def compute_task(ctx_inputs: dict, metric_ids: list,
                           assessment=None, engine_record=None, *, generation: int,
                           request_key) -> tuple:
        try:
            result = await pipeline.compute_metrics_only(ctx_inputs, metric_ids,
                                                        assessment=assessment,
                                                        engine_record=engine_record)
        except Exception:
            result = None
        return generation, request_key, result

    @reactive.effect
    def _maybe_compute():
        if current_step() != STEP_MEASURE:
            return
        la = loaded_assessment(); d = delin()
        if la is None or d is None or not _source_ready(d):
            return
        ci = d.get("ctx_inputs")
        if not ci:
            return
        d2 = _with_anchor(d)
        if d2 is not d:
            delin.set(d2)
            return
        es = engine_state()
        key = _auto_measure_key(la, d)
        with reactive.isolate():
            if computed_for() == key:
                return
        ids = [m["metricId"] for fn in la.metrics_by_function
               for m in fn.get("metrics", []) if m["metricId"] in _COMPUTED_IDS]
        if not ids:
            return
        computed_for.set(key)
        # The loaded assessment rides along so the site-engine adapters can be
        # gated on its predictorSource (the train/serve pairing rule); the engine
        # record the app already computed rides along so it never runs twice.
        compute_task(ci, ids, la, es.get("record") if es.get("status") == "ok" else None,
                     generation=_map_pick["generation"], request_key=key)
        ui.notification_show("Computing desktop metrics (STAF site engine / StreamCat lookup / 3DEP)…",
                             id="deep_compute", type="message", duration=None)

    @reactive.effect
    def _compute_done():
        if compute_task.status() in ("initial", "running"):
            return
        try:
            generation, request_key, res = compute_task.result()
        except Exception:
            return
        if generation != _map_pick["generation"]:
            return
        with reactive.isolate():
            d = delin()
            la = loaded_assessment()
            if (not d or la is None or not _source_ready(d)
                    or _auto_measure_key(la, d) != request_key):
                return
        ui.notification_remove("deep_compute")
        if not res:
            return
        _desktop["fill"] = (request_key, copy.deepcopy(res))     # a Blank scenario starts from it
        with reactive.isolate():
            mvs = dict(measured_values())
        n = 0
        for mid, entry in res.items():
            cur = mvs.get(mid) or {}
            if cur.get("value") in (None, "") and not cur.get("na"):
                mvs[mid] = {**cur, **entry}; n += 1   # merge so a prior note/photo survives prefill

        def _prefill(mv):
            filled = False
            for mid, entry in res.items():
                cur = mv.get(mid) or {}
                if cur.get("value") in (None, "") and not cur.get("na"):
                    mv[mid] = {**cur, **copy.deepcopy(entry)}
                    filled = True
            return filled
        with reactive.isolate():
            _merge_into_stored(_prefill)
        if n:
            measured_values.set(mvs)
            compute_nonce.set(compute_nonce() + 1)
            ui.notification_show(f"Auto-filled {n} desktop metrics. Edit any value to override.",
                                 type="message", duration=5)

    @render.ui
    def worksheet():
        step = current_step()
        if step not in (STEP_MEASURE, STEP_REPORT):
            return None
        return ui.div(
            ui.div(
                ui.div("DEEP · Assessment", class_="easi-pane-head"),
                ui.div(_stepper(step), class_="sfari-nav-steps"),
                # A plain button, not a Shiny input: www/measure.js delegates the click
                # to one field_forms_evt event (SFARI's pattern), so the dialog opens
                # from wherever the rail is rendered.
                ui.tags.button("Get Forms",
                               {"data-field-forms": "1", "type": "button",
                                "title": "The metrics of this assessment, the field worksheet "
                                         "to print, and the Excel calculator"},
                               class_="sfari-btn sfari-nav-desktop"),
                ui.output_ui("engine_line_ws"),
                ui.output_ui("streamcat_lookup_status_ws"),
                ui.output_ui("fn_nav"),
                class_="sfari-nav"),
            ui.div(ui.output_ui("fn_panel"), class_="sfari-fnpanel"),
            ui.div(ui.output_ui("scenario_bar"), ui.output_ui("rollup_rail"), class_="sfari-rollup"),
            class_="sfari-worksheet")

    @render.ui
    def fn_nav():
        if current_step() not in (STEP_MEASURE, STEP_REPORT):
            return None
        cur = current_fn()
        _sc, fresults = scored()
        fns = _walk_fns()
        items = []
        prev_disc = None
        for idx, fn in enumerate(fns):
            disc = fn.get("discipline", "")
            if disc != prev_disc:
                items.append(ui.div(disc, class_="sfari-nav-cat")); prev_disc = disc
            fr = fresults.get(fn["functionId"])
            dot = scoring.function_score_band_color(fr.score) if (fr and fr.score is not None) else "#dfe4ec"
            cls = ("sfari-nav-fn" + (" active" if idx == cur else "")
                   + (" unassessed" if fn.get("unassessed") else ""))
            items.append(ui.div(ui.span(class_="sfari-nav-dot", style=f"background:{dot};"),
                                ui.span(fn.get("functionName", "")),
                                {"data-idx": str(idx)}, class_=cls))
        return ui.TagList(*items)

    def _ws_line():
        """The worksheet's first line: the assessment in use, its version and its status
        (owner, 2026-10-14). Inside the function panel, whose footer keeps to the bottom."""
        with reactive.isolate():
            la = loaded_assessment()
        if la is None:
            return None
        return _assessment_line(la.assessment_name, _version_of(la.raw),
                                session.lifecycle_status(la.raw))

    @render.ui
    def fn_panel():
        if current_step() not in (STEP_MEASURE, STEP_REPORT):
            return None
        fns = _walk_fns()
        compute_nonce()  # re-render when desktop auto-compute fills values
        scenario_nonce()  # and when another scenario is shown
        if not fns:
            return ui.div("No assessment loaded.", class_="sfari-nav-empty")
        idx = max(0, min(len(fns) - 1, current_fn()))
        fn = fns[idx]
        fid = fn["functionId"]
        eyebrow = f"Function {idx + 1} of {len(fns)} · {fn.get('discipline', '')}"
        if fn.get("unassessed"):
            with reactive.isolate():
                panel = _unassessed_panel(fn, loaded_assessment(), eyebrow=eyebrow)
            return ui.div(_ws_line(), panel, _fn_footer(idx, len(fns)),
                          class_="sfari-fnpanel-inner")
        with reactive.isolate():
            mvs = measured_values()
            _sc, fresults = scored()
            delineation_now = delin()
            la_now = loaded_assessment()
        fr = fresults.get(fid)
        rows = []
        for m in fn.get("metrics", []):
            mid = m["metricId"]
            rc = mvs.get(mid) or {}
            # why the reach got its curve set, on the selector's hover
            stratum_note = (reference_support.stratifier_note(m, delineation_now)
                            if rc.get("stratumAuto") else "")
            rows.append(_metric_row(m, rc, midx=fr.metric_indices.get(mid) if fr else None,
                                    stratum_note=stratum_note))
        # Metrics of this function the assessment withholds: no defensible
        # reference pool exists, so there is no curve and nothing to enter.
        rows.extend(_withheld_card(w)
                    for w in reference_support.withheld_for_function(la_now, fid))
        total = len(fn.get("metrics", []))
        entered = sum(1 for mm in fn.get("metrics", []) if _is_entered(mvs.get(mm["metricId"])))
        return ui.div(
            _ws_line(),
            _fn_head(eyebrow, fn.get("functionName", "")),
            ui.div(_sec_lbl(entered, total), *rows, class_="sfari-ev-card"),
            _scorecard(fid, fr.score if fr else None),
            _fn_footer(idx, len(fns), (entered, total)),
            class_="sfari-fnpanel-inner")

    @render.ui
    def rollup_rail():
        if current_step() not in (STEP_MEASURE, STEP_REPORT):
            return None
        sc, _fr = scored()
        eci = sc["ecosystemConditionIndex"]; subs = sc["subIndices"]
        cats = sc["categoryLabels"]; catvals = sc["categorySubIndices"]
        fns = _fns()
        fscores = sc.get("functionScores", {})
        n_total = len(fns)
        n_scored = sum(1 for fn in fns if fn["functionId"] in fscores)
        chips = []
        for cat in CATEGORY_ORDER:
            lbl = cats.get(cat)
            if lbl is None:
                val = ui.span("—", class_="val", style="background:#eef1f6;color:#8a93a3;")
            else:
                col = scoring.index_band_color(catvals.get(cat, 0.0))
                val = ui.span(_FNF_SHORT.get(lbl, "—"), class_="val",
                              style=f"background:{col};color:#33415c;")
            chips.append(ui.div(ui.span(cat, class_="lab"), val, class_="sfari-cat-chip"))
        pct = (n_scored / n_total * 100) if n_total else 0
        report_primary = bool(n_total) and n_scored == n_total
        # Two denominators, two meanings. The progress bar measures DATA ENTRY over
        # the functions this bundle can score, so a field user can still reach 100%
        # on what they are able to fill in. The caption reports FRAMEWORK COVERAGE
        # against all 20, so "12 / 12 functions scored" can no longer read as a
        # complete STAF assessment.
        cov = assessments.coverage_of(loaded_assessment())
        cov_caption = assessments.coverage_caption(cov)
        return ui.TagList(
            _rail_delta(),
            ui.h4("Live rollup"),
            # During entry the headline is a running total, not a claim, and it says
            # so. It becomes a claim only once every outcome is measured.
            ui.div(ui.div(f"{eci:.2f}" if eci is not None
                          else f"{sc['ecosystemConditionIndexOverScored']:.2f}",
                          class_="sfari-eci"),
                   ui.div("Ecosystem Condition Index" if eci is not None else "Score so far",
                          class_="sfari-eci-lbl"), class_="sfari-eci-box"),
            (None if eci is not None else
             ui.div(scoring.index_claim(sc), class_="sfari-coverage-note")),
            _outcome_bar("Physical", subs["physical"]),
            _outcome_bar("Chemical", subs["chemical"]),
            _outcome_bar("Biological", subs["biological"]),
            ui.h4("Functional categories", style="margin-top:15px;"),
            ui.div(*chips, class_="sfari-cat-chips"),
            ui.div(ui.tags.span(style=f"width:{pct:.0f}%;"), class_="sfari-progress-bar"),
            ui.div(f"{n_scored} / {n_total} functions scored", class_="sfari-progress"),
            ui.div(cov_caption, class_="sfari-coverage-note") if cov_caption else None,
            _withheld_note(loaded_assessment()),
            ui.tags.button("Open report", {"data-report": "1", "type": "button"},
                           class_="sfari-btn sfari-rollup-report" + (" primary" if report_primary else "")),
        )

    # ---- the scenario chip, its dialogs, and the compare view ----
    @render.ui
    def scenario_bar():
        if current_step() not in (STEP_MEASURE, STEP_REPORT) or loaded_assessment() is None:
            return None
        scenario_rev()
        return staf_web.scenario_bar(_sc["set"])

    def _rail_delta():
        scenario_rev()
        sset = _sc["set"]
        if sset.active == BASELINE_ID:
            return None
        rows = _scenario_values()
        active = next(i for i, (sc_, _mv) in enumerate(rows) if sc_.id == sset.active)
        return staf_web.rail_delta(_comparison([rows[0], rows[active]]), 1)

    def _scenario_dialog(mode, *, name, description, start=BASELINE_ID, error=None):
        if mode == "new":
            ui.modal_show(staf_web.add_dialog(_sc["set"], name=name, description=description, start=start,
                                              hint=_ADD_HINT, error=error))
            return
        cur = _sc["set"].current
        title = "Describe Existing Conditions" if cur.is_baseline else "Rename or describe"
        ui.modal_show(staf_web.scenario_dialog(title=title, name=name, description=description,
                                               name_locked=cur.is_baseline, error=error,
                                               can_delete=mode == "edit" and not cur.is_baseline))

    @reactive.effect
    @reactive.event(input.staf_scenario_evt)
    def _scenario_event():
        ev = input.staf_scenario_evt() or {}
        action, sid = ev.get("action"), ev.get("id") or ""
        sset = _sc["set"]
        if action == "select" and sid:
            _switch_scenario(sid)
        elif action == "new":
            if not sset.can_add():
                ui.notification_show("Up to 10 scenarios.", type="warning", duration=4)
                return
            _sc["dialog"] = "new"
            _scenario_dialog("new", name=sset.default_name(), description="")
        elif action == "edit":
            _sc["dialog"] = "edit"
            _scenario_dialog("edit", name=sset.current.name, description=sset.current.description)
        elif action == "delete" and not sset.current.is_baseline:
            ui.modal_show(staf_web.delete_dialog(sset.current.name))
        elif action == "compare" and sset.has_alternatives():
            ui.modal_show(staf_web.compare_dialog(_comparison()))

    @reactive.effect
    @reactive.event(input.staf_sc_save)
    def _scenario_save():
        sset = _sc["set"]
        mode = _sc["dialog"]
        desc = (input.staf_sc_desc() or "").strip()
        name = sset.current.name
        if mode == "new" or not sset.current.is_baseline:
            name = (input.staf_sc_name() or "").strip()
        start = BASELINE_ID
        try:
            if mode == "new":
                # where the scenario starts (the Add dialog): a copy of any scenario, or blank
                start = input.staf_sc_from() or BASELINE_ID
                if start != staf_web.START_BLANK and start not in [s.id for s in sset.items]:
                    start = BASELINE_ID
                sset.set_state(sset.active, {"measured_values": _values_now()})
                if start == staf_web.START_BLANK:
                    new = sset.add(name, desc, state=_desktop_start())
                else:
                    new = sset.add(name, desc, copy_from=start)
                    new.state = {"measured_values": _without_photos((new.state or {}).get("measured_values"))}
                _show_values(new.state)
                _bump_scenarios(switched=True)
            else:
                cur = sset.current
                if not cur.is_baseline and name != cur.name:
                    sset.rename(cur.id, name)
                sset.describe(cur.id, desc)
                _bump_scenarios()
        except ValueError as exc:
            _scenario_dialog(mode, name=name, description=desc, start=start, error=str(exc))
            return
        ui.modal_remove()

    @reactive.effect
    @reactive.event(input.staf_sc_delete)
    def _scenario_delete():
        sset = _sc["set"]
        if not sset.current.is_baseline:
            sset.delete(sset.active)
            _show_values(sset.current.state)
            _bump_scenarios(switched=True)
        ui.modal_remove()

    def _summary_section():
        # the report is the shown scenario's alone: it names that scenario, and comparing stays in
        # Compare and the workbook's Summary tab (owner, 2026-10-03)
        scenario_rev()
        return ui.div(ui.h4("Assessment summary", style="margin-top:4px;"),
                      staf_web.summary_block(deep_book.summary_info(delin() or {}),
                                             scenario=staf_web.report_scenario(_sc["set"])),
                      class_="staf-report-summary")

    def _report_title():
        sset = _sc["set"]
        base = "DEEP Detailed Assessment Report"
        return base if not sset.has_alternatives() else f"{base} · {sset.current.name}"

    def _workbook_bytes(template):
        la, d = loaded_assessment(), delin() or {}
        try:
            return deep_book.build(template, la, d, _scenario_values())
        except Exception as exc:  # noqa: BLE001 - never a failed download: the single calculator instead
            print(f"DEEP: the scenario workbook failed ({exc!r}); serving the single calculator", flush=True)
            ec = _scenario_values()[0][1]                   # Existing Conditions
            return calculator.build_filled(template, la, ec, d)

    # ---- report modal ----
    @reactive.effect
    @reactive.event(input.open_report_evt)
    def _open_report():
        _request_report()

    def _report_identity():
        d = delin() or {}
        geometry = json.dumps([d.get("watershed_geojson"), d.get("reach_geojson")],
                              sort_keys=True, separators=(",", ":"))
        return _map_pick["generation"], current_step(), geometry, id(loaded_assessment())

    def _finish_report(*, opened=False):
        request = _report_request()
        if request is not None:
            _report_request.set(None)
            _report_state.set({"busy": False, "requestId": request["id"], "opened": opened})

    def _cancel_report():
        with reactive.isolate():
            if _report_request() is not None:
                report_map_task.cancel()
                _finish_report()

    def _request_report():
        if not _current_delineation() or loaded_assessment() is None:
            return
        identity = _report_identity()
        pending = _report_request()
        if pending is not None and pending["identity"] == identity:
            return
        _cancel_report()
        _report_serial["value"] += 1
        request_id = _report_serial["value"]
        d = delin()
        watershed = copy.deepcopy(d.get("watershed_geojson"))
        reach = copy.deepcopy(d.get("reach_geojson"))
        _report_request.set({"id": request_id, "identity": identity})
        _report_state.set({"busy": True, "requestId": request_id, "opened": False})
        report_map_task(request_id, watershed, reach)

    @reactive.effect
    async def _publish_report_state():
        await session_.send_custom_message("staf-report-state",
                                           {**_report_state(), "ns": str(session_.ns)})

    @reactive.effect
    def _cancel_obsolete_report():
        request = _report_request()
        if request is None:
            return
        source_lookup()  # lookup retries and replacement picks advance the site generation
        if not _current_delineation() or request["identity"] != _report_identity():
            with reactive.isolate():
                _cancel_report()

    @reactive.extended_task
    async def report_map_task(request_id, watershed, reach):
        try:
            minimap = await anyio.to_thread.run_sync(
                lambda: reportmap.svg(
                    delineation.display_simplify(watershed, max_vertices=700), reach),
                abandon_on_cancel=True)
            return request_id, minimap, None
        except Exception:
            return request_id, "", "Could not prepare the report. Please try again."

    @reactive.effect
    def _report_map_done():
        try:
            request_id, minimap, error = report_map_task.result()
        except Exception:
            return
        # Keep all report/score reads isolated: editing evidence must never reopen a modal.
        with reactive.isolate():
            request = _report_request()
            if request is None or request["id"] != request_id:
                return
            if request["identity"] != _report_identity() or not _current_delineation():
                _finish_report()
                return
            try:
                if error:
                    ui.notification_show(error, type="error", duration=5)
                else:
                    ui.modal_show(_report_modal(minimap_html=minimap))
                    _finish_report(opened=True)
                    return
            except Exception:
                ui.notification_show("Could not prepare the report. Please try again.",
                                     type="error", duration=5)
            _finish_report()

    def _report_modal(*, minimap_html):
        d = delin() or {}
        dl = d.get("delineation") or {}
        la = loaded_assessment()
        sc, _fr = scored()
        slat = dl.get("snapped_lat"); slon = dl.get("snapped_lon")
        coord = (f"{slat:.5f}, {slon:.5f}" if slat is not None and slon is not None else "—")
        # The watershed over a USGS topo basemap; the simplify the old inline
        # builder did is now the caller's, which keeps reportmap identical in
        # the three apps.
        minimap = minimap_html
        header = ui.div(
            ui.div(
                _report_heading(la),
                ui.div(f"{(la.source_citation if la else '')} · {dl.get('gnis_name') or '(unnamed reach)'}",
                       style="font-size:12px;color:#667;margin-top:3px;"),
                ui.div(f"Lat/Lon {coord}  ·  COMID {dl.get('comid')}  ·  HUC8 {dl.get('huc8')}",
                       style="font-size:12px;color:#667;margin-top:1px;"),
                ui.div(f"Drainage {_fmt_km2(dl.get('drainage_area_sqkm'))}  ·  Reach {_fmt_ft(dl.get('reach_length_ft'))}",
                       style="font-size:12px;color:#667;margin-top:1px;"),
                ui.div(f"Watershed basis: {report.watershed_basis_label(d)}  ·  Predictor source: "
                       f"{assessments.predictor_source_of(la) if la else 'streamcat'}",
                       style="font-size:12px;color:#667;margin-top:1px;"),
                style="flex:1 1 380px;min-width:0;"),
            (ui.HTML(minimap) if minimap else None),
            # SFARI's spacing, and the same wrap: a plain flex:1 lets the text
            # column squeeze the 290px map on a narrow window instead of letting
            # it drop below, and min-width:0 is what allows the text to shrink.
            style="display:flex;gap:20px;align-items:flex-start;flex-wrap:wrap;"
                  "margin-bottom:12px;")

        subs = sc["subIndices"]
        # The index is computed over the functions this assessment covers. Unmarked
        # it read as comparable to a full 20-function index, so the claim itself is
        # restricted in _index_claim_block and the coverage of the bundle is stated
        # under it.
        rcov = assessments.coverage_of(la) if la else None
        caveat = None
        if rcov and rcov["covered"] < rcov["total"]:
            excl = (f"{rcov['excluded']} documented as out of scope"
                    if rcov["declared"] else "coverage not declared")
            caveat = ui.div(
                f"This assessment covers {rcov['covered']} of {rcov['total']} STAF "
                f"functions ({excl}).",
                style="font-size:11px;color:#8a93a3;font-style:italic;margin-top:4px;")
        summary = ui.div(
            _index_claim_block(sc),
            caveat,
            _outcome_bar("Physical outcome", subs["physical"], indent=True),
            _outcome_bar("Chemical outcome", subs["chemical"], indent=True),
            _outcome_bar("Biological outcome", subs["biological"], indent=True))

        fscores = sc.get("functionScores", {})
        fbars = []
        prev_disc = None
        for fn in _fns():
            disc = fn.get("discipline", "")
            if disc != prev_disc:
                fbars.append(ui.div(disc, style="font-family:var(--font-head);font-weight:700;"
                                                 "color:var(--easi-accent);font-size:12px;margin:8px 0 2px;"))
                prev_disc = disc
            s = fscores.get(fn["functionId"])
            if s is None:
                fbars.append(_bar(fn.get("functionName", "") + " (not scored)", 0, "#eef1f6",
                                  vmax=15, fmt="{:.0f}", indent=True))
            else:
                fbars.append(_bar(fn.get("functionName", ""), s, scoring.function_score_band_color(s),
                                  vmax=15, fmt="{:.1f}", indent=True))

        mvs = measured_values()
        rows = []
        for fn, m, val, idx, meta in report._rows(la, mvs):
            ph = (mvs.get(m["metricId"]) or {}).get("photos") or []
            idx_txt = "ref. only" if meta["reference_only"] else ("—" if idx is None else f"{idx:.2f}")
            src_txt = report._source_cell_text(meta)
            rows.append(ui.tags.tr(
                ui.tags.td(fn.get("functionName", ""), style="color:#8a93a3;font-size:11px;"),
                ui.tags.td(m.get("metricName", m["metricId"]),
                           (ui.div(*[ui.tags.img({"src": p.get("uri", "")}) for p in ph],
                                   class_="sfari-report-photos") if ph else None),
                           (ui.div(meta["scored_against"]
                                   + (f" · Curve set: {meta['curve_set']}"
                                      if meta["curve_set"] else ""),
                                   class_="deep-report-support")
                            if meta["scored_against"] else None),
                           (ui.div(meta["advisory"], class_="deep-report-advisory")
                            if meta["advisory"] else None)),
                ui.tags.td("—" if val in (None, "") else str(val)),
                ui.tags.td(idx_txt,
                           style=f"background:{scoring.index_band_color(idx) if idx is not None else '#fff'};"),
                ui.tags.td(src_txt, style="font-size:11px;color:#45506a;"),
                ui.tags.td((m.get("curve") or {}).get("layerName", ""),
                           style="font-size:11px;color:#45506a;")))
        table = ui.tags.table(
            ui.tags.thead(ui.tags.tr(ui.tags.th("Function"), ui.tags.th("Metric"),
                                     ui.tags.th("Value"), ui.tags.th("Index"), ui.tags.th("Source"),
                                     ui.tags.th("Curve source"))),
            ui.tags.tbody(*rows), class_="easi-tbl")

        withheld_rows = report.withheld_rows(la, short=True)
        withheld_block = None
        if withheld_rows:
            withheld_block = ui.TagList(
                ui.h4("Metrics not scored", style="margin-top:14px;"),
                ui.div(reference_support.withheld_note(reference_support.withheld(la)),
                       style="font-size:11px;color:#8a93a3;margin-bottom:4px;"),
                ui.tags.table(
                    ui.tags.thead(ui.tags.tr(ui.tags.th("Metric"), ui.tags.th("Functions"),
                                             ui.tags.th("Reason"))),
                    ui.tags.tbody(*[ui.tags.tr(ui.tags.td(r[0]), ui.tags.td(r[1]),
                                               ui.tags.td(r[2]))
                                    for r in withheld_rows]),
                    class_="easi-tbl"))
        ref_statement = reference_support.reference_method_statement(la)

        body = ui.div(
            header,
            _summary_section(),
            ui.h4("Outcome sub-indices & Ecosystem Condition Index", style="margin-top:14px;"),
            summary,
            ui.h4("Function scores (0–15)", style="margin-top:14px;"),
            ui.div(*fbars),
            ui.h4("Metric values & curve indices", style="margin-top:14px;"),
            (ui.div(ref_statement, style="font-size:11px;color:#45506a;margin-bottom:6px;")
             if ref_statement else None),
            table,
            withheld_block,
            ui.div("Scores are computed automatically from the assessment's reference curves. "
                   "Confirm the curve source applies to your region/stream type.",
                   style="font-size:11px;color:#8a93a3;margin-top:10px;"),
            id="deep-report")
        return ui.modal(
            body, title=_report_title(), easy_close=True, size="xl",
            # the report's downloads, the same in every tool (owner, 2026-10-08): the completed
            # workbook only when a calculator is published for the loaded version
            footer=staf_web.report_footer(
                "dl_pdf", "dl_csv", "dl_geojson",
                workbook="dl_calc_filled" if _calculator_template() is not None else None))

    # ---- the Get Forms dialog (SFARI's shell, 2026-09-19) ----
    # One modal, size xl. The shell is static: the site line, the tab strip with
    # the downloads, and the Close button never re-render, so the open tab and
    # the table's scroll position survive every update. Three outputs inside
    # rebuild live: the status line (it owns the polling while the desktop
    # compute runs), the metrics table, and the preview (the worksheet for the
    # loaded assessment, served inline through a session route).
    @reactive.effect
    @reactive.event(input.field_forms_evt)
    def _open_field_forms():
        _cancel_report()
        ui.modal_show(_field_forms_modal())

    def _calculator_template():
        """The Excel calculator published for the loaded version, or None."""
        la = loaded_assessment()
        if la is None:
            return None
        try:
            return calculator.template_for(la)
        except Exception:  # noqa: BLE001 - the dialog still opens without it
            return None

    def _field_forms_modal():
        has_calc = _calculator_template() is not None
        return ui.modal(
            ui.output_ui("ff_site"),
            ui.navset_pill(
                ui.nav_panel("Metrics",
                             ui.output_ui("ff_status"),
                             ui.div(ui.output_ui("ff_table"), class_="ff-table-wrap"),
                             value="metrics"),
                ui.nav_panel("Field forms preview", ui.output_ui("ff_preview"),
                             value="preview"),
                ui.nav_spacer(),
                # the downloads every tool's Get Forms offers (owner, 2026-10-08); without a
                # calculator for the loaded version, a note stands where the workbooks would be
                *staf_web.forms_downloads(("dl_metrics_pdf", "Metrics PDF"), field_forms="dl_field_forms",
                                          workbooks=("dl_calc_filled", "dl_calc_blank") if has_calc else None),
                id="ff_tabs", selected="metrics"),
            title=staf_web.FORMS_TITLE, easy_close=True, size="xl",
            footer=ui.modal_button("Close"), class_="ff-modal-body")

    _FF_BADGE = {
        report.STATUS_AVAILABLE: "#d8ecd8;color:#1f6b32",
        report.STATUS_ENTERED: "#d8ecd8;color:#1f6b32",
        report.STATUS_PENDING: "#eef1f6;color:#5a6478",
        report.STATUS_UNAVAILABLE: "#f3d9d9;color:#8a2d2d",
        report.STATUS_REFERENCE_ONLY: "#e7ddf3;color:#5b3f8a",
        report.STATUS_FIELD: "#dce8f5;color:#2c4f7a",
        report.STATUS_NA: "#eef1f6;color:#5a6478",
        report.STATUS_WITHHELD: "#fdf0d6;color:#7a5b12",
    }

    def _ff_computing() -> bool:
        return compute_task.status() == "running"

    # suspend_when_hidden=False on every dialog output: they bind while the
    # modal is still hidden (Bootstrap's fade), and a suspended output never
    # resumes here.
    @output(suspend_when_hidden=False)
    @render.ui
    def ff_site():
        d = delin() or {}
        dl = d.get("delineation") or {}
        la = loaded_assessment()
        name = la.assessment_name if la is not None else "No assessment loaded"
        ref = selected_ref() or ""
        head = name + (f" ({ref})" if ref else "")
        if not dl:
            return ui.div(f"{head} · Delineate a reach to print the site on the forms.",
                          class_="ff-site")
        parts = [head, dl.get("gnis_name") or "(unnamed stream)", field_form._reach_id(dl)]
        coords = field_form._coords(dl)
        if coords:
            parts.append(coords)
        if dl.get("reach_length_ft") not in (None, "", "None"):
            try:
                parts.append(f"{float(dl.get('reach_length_ft')):,.0f} ft")
            except (TypeError, ValueError):
                pass
        return ui.div(" · ".join(p for p in parts if p), class_="ff-site")

    @output(suspend_when_hidden=False)
    @render.ui
    def ff_status():
        la = loaded_assessment()
        if la is None:
            return ui.div("Load an assessment to list its metrics.", class_="ff-status")
        computing = _ff_computing()
        rows = report.metric_rows(la, measured_values(), computing=computing)
        counts = report.metric_status_counts(rows)
        n = sum(counts.values())
        n_desk = sum(1 for r in rows if not r["repeat"] and r["code"] == "D")
        if computing:
            reactive.invalidate_later(1.0)
            text = ("Preparing field forms… computing the desktop metrics "
                    "(STAF site engine, StreamCat lookup, 3DEP).")
        elif not (delin() or {}).get("delineation"):
            text = (f"{n} metrics in this assessment. {n_desk} can be answered from the desk "
                    "once a reach is delineated.")
        else:
            avail = counts.get(report.STATUS_AVAILABLE, 0)
            text = (f"{avail} of {n_desk} desktop metrics answered. "
                    f"{counts.get(report.STATUS_FIELD, 0)} metrics are measured in the field.")
        if counts.get(report.STATUS_WITHHELD, 0):
            items = reference_support.withheld(la)
            n_held = sum(1 for w in items if reference_support.is_held(w))
            n_ins = len(items) - n_held
            if n_ins:
                text += (f" {n_ins} metric" + ("" if n_ins == 1 else "s")
                         + " not scored for insufficient reference support.")
            if n_held:
                text += (f" {n_held} metric" + ("" if n_held == 1 else "s")
                         + " held for review and not scored.")
        return ui.div(ui.span(text, {"role": "status", "aria-live": "polite"}),
                      class_="ff-status")

    @output(suspend_when_hidden=False)
    @render.ui
    def ff_table():
        la = loaded_assessment()
        if la is None:
            return None
        with reactive.isolate():
            computing = _ff_computing()
        dim = "color:#8a93a3;font-size:11px;"
        trs = []
        for r in report.metric_rows(la, measured_values(), computing=computing):
            badge = ui.span(r["status"], class_="ff-badge",
                            style=f"background:{_FF_BADGE.get(r['status'], '#eef1f6;color:#5a6478')};")
            value = (ui.tags.b(r["value"]) if r["value"]
                     else ui.span("—", style="color:#8a93a3;"))
            metric = r["metric"] + (f" ({r['units']})" if r["units"] else "")
            trs.append(ui.tags.tr(
                ui.tags.td(r["discipline"], style=dim),
                ui.tags.td(r["function"], style=dim),
                ui.tags.td(metric),
                ui.tags.td(r["code"], style="font-size:11px;text-align:center;"),
                ui.tags.td(r["method"], style="font-size:11px;color:#45506a;"),
                ui.tags.td(badge, style="font-size:11px;"),
                ui.tags.td(value, style="font-size:11px;color:#2f3a52;"),
                ui.tags.td(r["source"], style="font-size:11px;")))
        return ui.tags.table(
            ui.tags.thead(ui.tags.tr(ui.tags.th("Discipline"), ui.tags.th("Function"),
                                     ui.tags.th("Metric"),
                                     # inline: the dialog's stylesheet block is SFARI's, byte for byte
                                     ui.tags.th("F/D", {"title": "F: measured in the field. "
                                                                 "D: answered from the desk."},
                                                style="white-space:nowrap;text-align:center;"),
                                     ui.tags.th("How it is measured"), ui.tags.th("Status"),
                                     ui.tags.th("Value"), ui.tags.th("Source"))),
            ui.tags.tbody(*trs), class_="easi-tbl ff-table", id="deep-field-form-metrics")

    # The preview: the worksheet for the loaded assessment, served inline by a
    # session route. The route runs outside any reactive context, so it reads
    # the three values it needs under isolate().
    def _ff_preview_route(request):
        from starlette.responses import Response
        with reactive.isolate():
            la = loaded_assessment()
            pdf = report.build_field_forms_pdf(la, ref=selected_ref() or "",
                                               measured=measured_values(),
                                               delineation=delin() or {})
        name = report.field_forms_filename(la)
        return Response(pdf, media_type="application/pdf",
                        headers={"Content-Disposition": f"inline; filename={name}",
                                 "Cache-Control": "no-store"})

    _ff_preview_url = session_.dynamic_route("field_forms_preview", _ff_preview_route)
    _ff_preview_serial = {"n": 0}

    @output(suspend_when_hidden=False)
    @render.ui
    def ff_preview():
        # Re-render (and so reload the frame) when what the worksheet prints changes.
        loaded_assessment(); measured_values(); delin()
        _ff_preview_serial["n"] += 1
        sep = "&" if "?" in _ff_preview_url else "?"
        return ui.div(
            ui.tags.iframe({"src": f"{_ff_preview_url}{sep}v={_ff_preview_serial['n']}",
                            "title": "Field forms preview"}, class_="ff-preview-frame"),
            class_="ff-preview")

    # ---- exports + resumable session ----
    def _assessment_raw():
        la = loaded_assessment()
        return la.raw if la is not None else {}

    def _site_region():
        """Resolved {level3, state} for the snapped site — stamped into the session and
        reports so a completed assessment records where the point fell (Part D)."""
        dd = (delin() or {}).get("delineation") or {}
        return assessments.resolve_site_regions(dd.get("snapped_lat"), dd.get("snapped_lon"))

    @render.download(filename="deep-assessment.json")
    def save_session():
        _saved_fp.set(_work_fp())
        yield session.dump(delin() or {}, _assessment_raw(), _session_scenarios(), region=_site_region())

    @render.download(filename=lambda: report.report_filename(
        loaded_assessment(), staf_web.scenario_suffix(_sc["set"]), "csv"))
    def dl_csv():
        sc, _fr = scored()
        yield report.build_csv(delin() or {}, loaded_assessment(), measured_values(), sc,
                               region=_site_region())

    @render.download(filename=lambda: report.report_filename(
        loaded_assessment(), staf_web.scenario_suffix(_sc["set"]), "geojson"))
    def dl_geojson():
        sc, _fr = scored()
        yield report.build_geojson(delin() or {}, loaded_assessment(), sc, region=_site_region(),
                                   measured=measured_values())

    @render.download(filename=lambda: report.report_filename(
        loaded_assessment(), staf_web.scenario_suffix(_sc["set"]), "pdf"))
    def dl_pdf():
        sc, _fr = scored()
        yield report.build_pdf(delin() or {}, loaded_assessment(), measured_values(), sc,
                               region=_site_region(), scenario=staf_web.report_scenario(_sc["set"]))

    @render.download(filename=lambda: report.field_forms_filename(loaded_assessment()))
    def dl_field_forms():
        yield report.build_field_forms_pdf(loaded_assessment(), ref=selected_ref() or "",
                                           measured=measured_values(), delineation=delin() or {})

    @render.download(filename=lambda: report.metrics_filename(loaded_assessment()))
    def dl_metrics_pdf():
        yield report.build_metrics_pdf(loaded_assessment(), ref=selected_ref() or "",
                                       measured=measured_values(), delineation=delin() or {})

    # The Excel calculator of the loaded version: the blank byte for byte, and a
    # copy with the worksheet's values typed in (it recalculates when Excel opens it).
    @render.download(filename=lambda: calculator.blank_filename(loaded_assessment()), media_type=staf_web.XLSX_MEDIA_TYPE)
    def dl_calc_blank():
        template = _calculator_template()
        if template is None:
            return
        yield template

    @render.download(filename=lambda: calculator.filled_filename(loaded_assessment()), media_type=staf_web.XLSX_MEDIA_TYPE)
    def dl_calc_filled():
        template = _calculator_template()
        if template is None:
            return
        yield _workbook_bytes(template)

    @reactive.effect
    @reactive.event(input.load_session)
    def _load_session():
        finfo = input.load_session()
        if not finfo:
            return
        try:
            # the reader refuses another tool's file and a malformed one before anything changes
            with open(finfo[0]["datapath"], encoding="utf-8") as fh:
                st = session.load(fh.read())
        except Exception as exc:  # noqa: BLE001
            ui.notification_show(f"Could not load assessment: {exc}", type="error", duration=6)
            return
        # today's status of the same version, then a Draft's notice; Cancel leaves the work
        # on screen as it is
        st = _with_current_lifecycle(st)
        _through_draft_notice(st.get("assessment") or {}, lambda: _restore_session(st))

    def _restore_session(st):
        """Put an opened assessment file on screen: its site, its assessment, its scenarios."""
        _map_pick["generation"] += 1
        d = st.get("delineation") or {}
        delin.set(d)
        _delin_generation.set(_map_pick["generation"])
        _lookup_request.clear(); _lookup_progress.clear(); _no_watershed.clear()
        stage.set("")
        _restore_scenarios(st.get("scenarios"))          # every scenario's values, the saved one shown
        computed_for.set(None)  # restored site/version must recompute desktop metrics
        se = d.get("siteEngine") if isinstance(d, dict) else None
        engine_state.set({"status": "ok", "record": se, "reason": None}
                         if se and se.get("status", "ok") == "ok"
                         else dict(se) if se else {"status": "idle"})
        point = _saved_lookup_point(d)
        snapped_point.set(point)
        anchor = d.get("siteAnchor")
        if comid_anchor.comid(anchor) is None:
            anchor = (d.get("ctx_inputs") or {}).get("siteAnchor")
        if comid_anchor.comid(anchor) is None:
            anchor = (comid_anchor.synthetic((d.get("delineation") or {}).get("comid"))
                      or comid_anchor.synthetic((d.get("ctx_inputs") or {}).get("comid")))
        if not _valid_lookup_point(point):
            anchor = None
        site_anchor.set(anchor)
        evidence_reach.set(comid_anchor.legend_reach(anchor))
        _set_lookup("ready" if comid_anchor.comid(anchor) is not None else
                    "finding" if point else "failed")
        if _source_ready():
            d = _with_anchor(d, _map_pick["generation"])
            delin.set(d)
        raw = st.get("assessment") or {}
        loaded_assessment.set(None); selected_ref.set(None)
        if raw:
            try:
                loaded_assessment.set(assessments.LoadedAssessment.from_dict(raw))
            except Exception:  # noqa: BLE001
                loaded_assessment.set(None); selected_ref.set(None)
            else:
                # Without this the next delineation would see no chosen ref, adopt
                # whatever covers the point, and wipe the values just restored.
                selected_ref.set(_session_ref(st, raw))
        if _HAS_MAP:
            for k in ("ws", "reach", "marker", "route", "scored"):
                _remove_layer(k)
            try:
                if d.get("watershed_geojson"):
                    _add_layer("ws", GeoJSON(data=delineation.display_simplify(d["watershed_geojson"]),
                                             style=WATERSHED_STYLE, name="Watershed"))
                if d.get("reach_geojson"):
                    _add_layer("reach", GeoJSON(data=d["reach_geojson"], style=REACH_STYLE,
                                                name="Assessment reach"))
                if point:
                    _place_pin(point[0], point[1])
                    b = delineation.geojson_bounds(d.get("watershed_geojson"), d.get("reach_geojson"))
                    if b:
                        _MAP.fit_bounds(b)
                # the StreamCat reach's chrome: the dashed route at once, the
                # glow once the reach geometry is fetched (scored_task)
                seg = comid_anchor.route_segment(anchor)
                if seg:
                    _add_layer("route", GeoJSON(data=seg, style=ROUTE_STYLE,
                                                name="Downstream reach"))
                    if _layers.get("marker") is not None:
                        _add_layer("marker", _layers["marker"])
                cid = comid_anchor.comid(anchor)
                if cid is not None:
                    scored_task(cid, _map_pick["generation"])
            except Exception:  # noqa: BLE001
                pass
            if point and comid_anchor.comid(anchor) is None:
                if isinstance(point[3], int) and not isinstance(point[3], bool) and point[3] > 0:
                    _start_lookup(point[0], point[1], point)
                else:
                    # Older sessions saved coordinates without the HR reach ID.
                    # Re-snap before routing; repeatedly passing an ID-less HR hit
                    # to the classifier would otherwise make Retry a dead end.
                    _set_lookup("snapping")
                    coord_snap_task(point[0], point[1], _map_pick["generation"])
        elif point and comid_anchor.comid(anchor) is None:
            _set_lookup("failed", detail="The stream map is unavailable in this deployment.")
        current_fn.set(0)
        current_step.set(STEP_MEASURE if loaded_assessment() is not None else STEP_BASIN)
        _saved_fp.set(_work_fp())                      # just opened: nothing unsaved yet
        ui.notification_show("Assessment loaded. Resuming.", type="message", duration=4)


# the STAF app starts this server as a module, its ids under the tool's prefix;
# ``server`` itself stays a plain top-level function (the tests read its source)
tool_server = module.server(server)

app = App(app_ui, server, static_assets=Path(__file__).parent / "www")
