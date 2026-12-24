"""Fixtures for the read-only SFARI review page (src/review, tests/review.test.ts): fictional assessment
files written as SFARI's own Save writes them, and what SFARI's own reader and scoring make of them.

The reach is invented ("Cedar Run (Reach 04)"): no coordinates, no geometry and no identifier of a real
stream. Its desktop evidence comes from SFARI's own adapters (sfari/evidence.py) over invented lookups:
no service is asked and no bundle is read (the five lookups of the pull are replaced before it runs).

Writes ``tests/fixtures/review/``:

- ``cedar-run-reach-04.json``: Existing Conditions with 19 of 20 functions scored (floodplain
  connectivity blank, sediment continuity an explicit 0, one metric Not Applicable, one score that
  differs from its suggestion, three photos) and the alternative "Reconnected reach" (all 20 scored, no
  photos), saved with the alternative shown. The wetland layer did not answer.
- ``cedar-run-reach-04-no-wetland.json``, ``-strips.json``, ``-entrenchment-only.json``: the same file
  with another record for lateral floodplain inundation (the layer answered with no wetland; it
  answered with wetland area; only the entrenchment ratio is there).
- ``sfari-document-example.json``: the SFARI document's worked example (its published sub-indices are
  0.55, 0.70 and 0.30, its index 0.52).
- ``review_ref.json``: for each file what ``session.load`` reads, each scenario's ``score_assessment``
  and suggestions, the scenarios' comparison, the lookups and the 22 evidence entries of each pull; and
  the files a reader must refuse or flag (``problems``), each with what SFARI's reader does with it.

Run with the repo's .venv:

    .venv\\Scripts\\python apps/staf-web/parity/make_review_fixtures.py
"""
from __future__ import annotations

import asyncio
import base64
import copy
import hashlib
import io
import json
import os
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[3]
HERE = Path(__file__).resolve().parents[1]
OUT = HERE / "tests" / "fixtures" / "review"
SAVED_AT = "2026-11-18T15:42:07Z"
LATERAL = "floodplain-connectivity-lateral-floodplain-inundation"

LIKERT = {"SA": "Strongly Agree", "A": "Agree", "N": "Neutral", "D": "Disagree", "SD": "Strongly Disagree",
          "NA": "Not Applicable"}

#: each function's score and its four metrics' ratings, in the metrics' order ("" leaves one unrated;
#: a score of None leaves the function blank)
EXISTING = {
    "catchment-hydrology": (9, "A N A D"),
    "surface-water-storage": (7, "N D N -"),
    "reach-inflow": (8, "A N D N"),
    "streamflow-regime": (11, "A A SA N"),
    "low-flow-baseflow-dynamics": (10, "A N A A"),
    "high-flow-dynamics": (6, "D N D -"),
    "floodplain-connectivity": (None, "A N D -"),
    "hyporheic-connectivity": (7, "N D N A"),
    "channel-evolution": (6, "A A N NA"),
    "channel-floodplain-dynamics": (5, "D D N SD"),
    "sediment-continuity": (0, "SD D SD SD"),
    "bed-composition-bedform-dynamics": (8, "N N A D"),
    "light-thermal-regime": (12, "SA A A A"),
    "carbon-processing": (10, "A N A A"),
    "nutrient-cycling": (9, "A N N A"),
    "water-soil-quality": (11, "A A A A"),
    "habitat-provision": (7, "N D N N"),
    "population-support": (8, "N N N A"),
    "community-dynamics": (9, "A N N A"),
    "watershed-connectivity": (4, "D SD D D"),
}
#: what the alternative changes
RECONNECTED = {
    "floodplain-connectivity": (12, "SA A A A"),
    "high-flow-dynamics": (9, "A N A N"),
    "channel-floodplain-dynamics": (9, "A N N N"),
    "sediment-continuity": (5, "D N D D"),
    "hyporheic-connectivity": (9, "N D N A"),
    "habitat-provision": (10, "N D N N"),
    "watershed-connectivity": (9, "D SD D D"),
}
FUNCTION_NOTES = {
    "existing": {
        "channel-evolution": "Recent incision upstream of the crossing outweighs the bank condition.",
        "sediment-continuity": "Culvert outlet is perched. No bedload passes at the flows observed.",
    },
    "s2": {
        "floodplain-connectivity": "Berm removed along 600 ft of the left bank.",
        "sediment-continuity": "Culvert replaced with an open-bottom span.",
    },
}
#: the SFARI document's worked example (apps/sfari/tests/test_scoring.py DOC_EXAMPLE)
DOCUMENT = {
    "catchment-hydrology": 8, "surface-water-storage": 15, "reach-inflow": 7, "streamflow-regime": 12,
    "low-flow-baseflow-dynamics": 4, "high-flow-dynamics": 11, "floodplain-connectivity": 9,
    "hyporheic-connectivity": 13, "channel-evolution": 5, "channel-floodplain-dynamics": 10,
    "sediment-continuity": 6, "bed-composition-bedform-dynamics": 5, "light-thermal-regime": 12,
    "carbon-processing": 13, "nutrient-cycling": 13, "water-soil-quality": 10, "habitat-provision": 2,
    "population-support": 3, "community-dynamics": 4, "watershed-connectivity": 1,
}

#: the invented site the adapters read (the pull's inputs; never written into a file)
CI = {"lat": 0.0, "lon": 0.0, "comid": None, "huc8": None, "reach_geojson": None, "drainage_area_sqkm": 18.4,
      "slope": 0.0042, "fcode": 46006, "stream_order": 3, "sinuosity": 1.18, "siteAnchor": None}
ENGINE_VALUES = {
    "imperviousPctWatershed": 6.2, "imperviousPct2001Watershed": 4.9, "cropPctWatershed": 21.0,
    "hayPasturePctWatershed": 9.5, "roadDensity": 1.34, "roadCrossingDensity": 0.41, "roadCrossings": 7,
    "woodyWetlandPctWatershed": 1.1, "herbWetlandPctWatershed": 0.4, "forestPctRiparian": 38.0,
    "shrubPctRiparian": 4.0, "grasslandPctRiparian": 6.5, "woodyWetlandPctRiparian": 2.5,
    "herbWetlandPctRiparian": 1.0, "soilKFactor": 0.31, "damCount": 1, "damStorageAcreFt": 42.0,
    "damStoragePerSqkm": 2.28, "baseflowIndexPct": 41.0,
}
XS_VALUES = {"entrenchmentRatio": 2.31, "bankHeightRatio": 1.12, "bankfullWidthM": 8.4}
NO_WETLAND = {"acres": 0.0, "stripAcres": 88.9, "pctOfStrip": 0.0,
              "bySystem": {"riverine": 0.0, "palustrine": 0.0, "lacustrine": 0.0, "estuarine": 0.0, "marine": 0.0},
              "flowlines": 2, "halfWidthM": 150.0}
STRIPS = {"acres": 12.4, "stripAcres": 88.9, "pctOfStrip": 13.9,
          "bySystem": {"riverine": 1.85, "palustrine": 10.55, "lacustrine": 0.0, "estuarine": 0.0, "marine": 0.0},
          "flowlines": 2, "halfWidthM": 150.0}
#: the four records of lateral floodplain inundation: (file suffix, the wetland lookup's answer, with sections)
VARIANTS = [("", None, False), ("-no-wetland", NO_WETLAND, False), ("-strips", STRIPS, False),
            ("-entrenchment-only", None, True)]


def photo(seed: int) -> str:
    """A small synthetic JPEG as the page stores a photo (a data URI)."""
    from PIL import Image
    im = Image.new("RGB", (64, 48))
    px = im.load()
    for y in range(48):
        for x in range(64):
            px[x, y] = ((x * 4 + seed * 31) % 256, (y * 5 + seed * 17) % 256, ((x + y) * 3 + seed) % 256)
    buf = io.BytesIO()
    im.save(buf, format="JPEG", quality=82)
    return "data:image/jpeg;base64," + base64.b64encode(buf.getvalue()).decode("ascii")


def entries(spec: dict, metrics_by_fn: dict, notes: dict) -> dict:
    """A scenario's ``{"metric_scores", "function_scores"}`` from a spec, as the worksheet holds them."""
    ms: dict = {}
    fs: dict = {}
    for fid, (score, ratings) in spec.items():
        for m, code in zip(metrics_by_fn[fid], ratings.split()):
            if code != "-":
                ms[m["metricId"]] = {"likert": LIKERT[code]}
        rec: dict = {}
        if score is not None:
            rec["score"] = score
        if notes.get(fid):
            rec["note"] = notes[fid]
        if rec:
            fs[fid] = rec
    return {"metric_scores": ms, "function_scores": fs}


def main() -> int:
    os.environ["STAF_DATA_SOURCE"] = "bundle"
    os.environ["STAF_DATA_BUNDLE"] = str(REPO / "apps" / "hr-data" / "data")
    sys.path.insert(0, str(REPO / "apps" / "sfari"))
    from sfari import config, engine_prefill, evidence, scoring, session
    from sfari import workbook as staf_book
    from sfari._vendor.staf_workbook import assessment_file
    from sfari._vendor.staf_workbook.model import compare as cmp
    from sfari._vendor.staf_workbook.model.scenarios import ScenarioSet

    # no services and no bundle: the pull's five lookups answer what this script gives them
    answers: dict = {}
    evidence.nid_barriers.barriers_near = lambda *a, **k: answers["nid"]
    evidence.wqp.median_value = lambda kind, *a, **k: answers[kind]
    evidence.nwis.flow_stats = lambda *a, **k: answers["flow"]
    evidence.nwi.wetlands_for_reach = lambda *a, **k: answers["nwi"]
    evidence.streamcat.metrics_by_comid = lambda *a, **k: answers["streamcat"]

    functions = sorted(config.functions(), key=lambda f: f["order"])
    fn_ids = [f["id"] for f in functions]
    metrics_by_fn: dict = {}
    for m in config.metrics():
        metrics_by_fn.setdefault(m["functionId"], []).append(m)

    def record(sections: bool) -> dict:
        values = dict(ENGINE_VALUES, **(XS_VALUES if sections else {}))
        return {"status": "ok", "engineVersion": engine_prefill.engine_version(),
                "watershed": {"areaSqkm": 18.4, "areaAgreement": 0.98},
                "metrics": {k: {"value": v} for k, v in values.items()}}

    def pull(nwi, sections: bool) -> dict:
        answers.update(nid=[], tn=None, tp=None, flow=None, nwi=nwi, streamcat={})
        state = {"status": "ok", "reason": None, "record": record(sections)}
        got = asyncio.run(evidence.pull(dict(CI), engine=state))
        return {"ci": CI, "state": state,
                "prefetched": {"nid": [], "tn": None, "tp": None, "flow": None, "nwi": nwi, "streamcat": {}},
                "evidence": got}

    def delineation(sections: bool) -> dict:
        return {"status": "ok", "watershedBasis": "site-engine", "siteEngine": record(sections),
                "delineation": {"comid": None, "nhdplus_id": None, "gnis_name": "Cedar Run (Reach 04)", "network": None,
                                "huc8": None, "huc12": None, "drainage_area_sqkm": 18.4, "slope": 0.0042,
                                "stream_order": 3, "sinuosity": 1.18, "fcode": 46006, "snapped_lat": None,
                                "snapped_lon": None, "watershed_area_sqkm": 18.4, "reach_length_ft": 1200.0,
                                "warnings": []},
                "watershed_geojson": None, "reach_geojson": None,
                "ctx_inputs": {"comid": None, "huc8": None, "watershed_geojson": None, "reach_geojson": None,
                               "drainage_area_sqkm": 18.4, "slope": 0.0042, "fcode": 46006, "stream_order": 3,
                               "sinuosity": 1.18, "watershedBasis": "site-engine"}}

    # ---------------------------------------------------------------- the scenarios
    existing = entries(EXISTING, metrics_by_fn, FUNCTION_NOTES["existing"])
    fc = [m["metricId"] for m in metrics_by_fn["floodplain-connectivity"]]
    sed = [m["metricId"] for m in metrics_by_fn["sediment-continuity"]]
    existing["metric_scores"][fc[0]].update(note="Two abandoned side channels on the right floodplain.",
                                            photos=[{"id": "p1", "uri": photo(1)}, {"id": "p2", "uri": photo(2)}])
    existing["metric_scores"][sed[0]].update(note="Perched outlet, 1.5 ft drop.", photos=[{"id": "p3", "uri": photo(3)}])
    # a copy brings its scores and notes; photos stay with the original (the worksheet's rule)
    alt = copy.deepcopy(existing)
    for rec in alt["metric_scores"].values():
        rec.pop("photos", None)
    changed = entries(RECONNECTED, metrics_by_fn, FUNCTION_NOTES["s2"])
    for mid, rec in changed["metric_scores"].items():
        alt["metric_scores"].setdefault(mid, {}).update(rec)
    alt["function_scores"].update(changed["function_scores"])

    def block(states: list, active: str) -> dict:
        """The file's ``scenarios``: ``[(name, description, state), ...]``, Existing Conditions first."""
        sset = ScenarioSet()
        sset.baseline.description = states[0][1]
        sset.set_state("existing", states[0][2])
        for name, description, state in states[1:]:
            sset.add(name, description, state=state)
        sset.select(active)
        return assessment_file.scenarios_block(sset, sset.current.state)

    cedar = [("Existing Conditions", "Surveyed 14 October 2026.", existing),
             ("Reconnected reach", "Culvert replaced and the left bank berm removed.", alt)]

    def digest(value) -> str:
        """A digest of what a reader returned (keys sorted, compact, UTF-8), as the tools fingerprint state."""
        return hashlib.sha256(json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
                              .encode("utf-8")).hexdigest()

    def reference(text: str, pulled: dict | None, keep_loaded: bool = False) -> dict:
        """What SFARI's own reader and scoring make of a file."""
        loaded = session.load(text)
        items = (loaded["scenarios"] or {}).get("items") or []
        scenarios = []
        for item in items:
            state = item.get("state") or {}
            fs = state.get("function_scores") or {}
            ms = state.get("metric_scores") or {}
            scores = dict((fid, (v or {}).get("score")) for fid, v in fs.items())
            scenarios.append({
                "id": item["id"], "name": item["name"], "description": item.get("description", ""),
                "scores": scores,
                "nScored": sum(1 for fid in fn_ids if scores.get(fid) is not None),
                "scored": scoring.score_assessment(scores),
                "suggestions": dict((fid, scoring.likert_to_score(
                    [(ms.get(m["metricId"]) or {}).get("likert") for m in metrics_by_fn[fid]])) for fid in fn_ids),
                "functionBands": dict((fid, scoring.function_score_band_label(scores[fid]))
                                      for fid in fn_ids if scores.get(fid) is not None),
            })
        names = [s["name"] for s in scenarios]
        c = staf_book.comparison(names, [(item.get("state") or {}).get("function_scores") or {} for item in items])
        comparison = {"names": names,
                      "rows": [{"key": r.key, "label": r.label, "group": r.group, "digits": r.digits,
                                "values": [cmp.fmt_measure(v, r.digits) for v in r.values],
                                "deltas": [list(d) if d else None for d in r.deltas],
                                "deltaText": [cmp.fmt_delta(d, r.digits) for d in r.deltas],
                                "signs": [cmp.delta_sign(d) for d in r.deltas]} for r in c.rows]}
        data = text.encode("utf-8")
        return {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
                "loaded": loaded if keep_loaded else None, "loadedDigest": digest(loaded),
                "active": (loaded["scenarios"] or {}).get("active"), "scenarios": scenarios, "comparison": comparison,
                "pull": pulled}

    OUT.mkdir(parents=True, exist_ok=True)
    out: dict = {"savedAt": SAVED_AT, "functionOrder": fn_ids, "files": {}, "problems": []}
    main_text = ""
    for suffix, nwi, sections in VARIANTS:
        pulled = pull(nwi, sections)
        text = assessment_file.dump(session.TOOL, delineation(sections),
                                    {"evidence": pulled["evidence"], "cross_section": None},
                                    block(cedar, "s2"), saved_at=SAVED_AT)
        name = f"cedar-run-reach-04{suffix}.json"
        (OUT / name).write_text(text, encoding="utf-8", newline="\n")
        out["files"][name] = reference(text, pulled, keep_loaded=not suffix)
        if not suffix:
            main_text = text
        print(f"{name}: {len(text.encode('utf-8'))} bytes; lateral inundation: "
              f"{pulled['evidence'][LATERAL]['status']} {pulled['evidence'][LATERAL]['value_text'] or pulled['evidence'][LATERAL]['note']!r}")

    doc_state = {"metric_scores": {}, "function_scores": dict((fid, {"score": s}) for fid, s in DOCUMENT.items())}
    doc_text = assessment_file.dump(
        session.TOOL, {"delineation": {"gnis_name": "SFARI document example", "reach_length_ft": 1000.0}},
        {"evidence": {}, "cross_section": None},
        block([("Existing Conditions", "The worked example of the SFARI document.", doc_state)], "existing"),
        saved_at=SAVED_AT)
    (OUT / "sfari-document-example.json").write_text(doc_text, encoding="utf-8", newline="\n")
    out["files"]["sfari-document-example.json"] = reference(doc_text, None, keep_loaded=True)

    # ---------------------------------------------------------------- files to refuse or to flag
    # each is the main file with one change; to keep them small it carries one evidence record and no
    # photos (the two photo cases put the photos back)
    full = json.loads(main_text)
    base = copy.deepcopy(full)
    base["toolData"]["evidence"] = {LATERAL: full["toolData"]["evidence"][LATERAL]}
    for rec in base["scenarios"]["items"][0]["state"]["metric_scores"].values():
        rec.pop("photos", None)
    photos = copy.deepcopy(full["scenarios"]["items"][0]["state"]["metric_scores"][fc[0]]["photos"])

    def changed_file(change) -> str:
        """The main file with one change, written as Save writes a file."""
        raw = copy.deepcopy(base)
        change(raw)
        return assessment_file.dump(raw["tool"], raw["delineation"], raw["toolData"], raw["scenarios"],
                                    saved_at=raw["savedAt"])

    def raw_file(change) -> str:
        """The main file with a change the writer would not make (its head lines), as text."""
        raw = copy.deepcopy(base)
        change(raw)
        lines = [f"  {json.dumps(k)}: " + json.dumps(v, ensure_ascii=False, separators=(",", ":")) for k, v in raw.items()]
        return "{\n" + ",\n".join(lines) + "\n}\n"

    def existing_of(raw: dict) -> dict:
        return raw["scenarios"]["items"][0]["state"]

    def duplicate(raw):
        again = copy.deepcopy(raw["scenarios"]["items"][1])
        again["name"] = "Second copy"
        raw["scenarios"]["items"].append(again)

    def without_existing(raw):
        raw["scenarios"]["items"] = raw["scenarios"]["items"][1:]

    def unknown_ids(raw):
        existing_of(raw)["function_scores"]["made-up-function"] = {"score": 9}
        existing_of(raw)["metric_scores"]["made-up-metric"] = {"likert": "Agree"}
        raw["toolData"]["evidence"]["made-up-metric"] = {"status": "ok", "value_text": "invented"}

    def remote_photo(raw):
        again = copy.deepcopy(photos)
        again[0]["uri"] = "https://example.invalid/pixel.png"
        existing_of(raw)["metric_scores"][fc[0]]["photos"] = again

    def cut_photo(raw):
        again = copy.deepcopy(photos)
        again[1]["uri"] = again[1]["uri"][: len(again[1]["uri"]) // 2]
        existing_of(raw)["metric_scores"][fc[0]]["photos"] = again

    def nothing_scored(raw):
        for item in raw["scenarios"]["items"]:
            for rec in item["state"]["function_scores"].values():
                rec.pop("score", None)

    def legacy(raw_text: str) -> str:
        """The file as SFARI wrote one before the shared format, two functions marked Not Applicable."""
        raw = json.loads(raw_text)
        state = copy.deepcopy(existing_of(raw))
        state["function_scores"]["floodplain-connectivity"] = {"na": True}
        state["function_scores"]["hyporheic-connectivity"]["na"] = True
        alt_item = copy.deepcopy(raw["scenarios"]["items"][1])
        return json.dumps({"schemaVersion": 1, "method": "SFARI", "delineation": raw["delineation"],
                           "metric_scores": state["metric_scores"], "function_scores": state["function_scores"],
                           "evidence": raw["toolData"]["evidence"], "cross_section": None,
                           "scenarios": {"version": 1, "active": "existing", "next": 3, "items": [alt_item]}})

    light_text = changed_file(lambda r: None)
    problems = [
        ("future-version", raw_file(lambda r: r.update(formatVersion=2))),
        ("version-as-float", raw_file(lambda r: r.update(formatVersion=1.0))),
        ("wrong-tool", raw_file(lambda r: r.update(tool="EASI"))),
        ("cut-short", light_text[:400]),
        ("byte-order-mark", "\ufeff" + light_text),
        ("scenarios-a-list", raw_file(lambda r: r.update(scenarios=[]))),
        ("duplicate-scenario", changed_file(duplicate)),
        ("unknown-active", changed_file(lambda r: r["scenarios"].update(active="s9"))),
        ("no-existing-item", changed_file(without_existing)),
        ("score-out-of-range", changed_file(lambda r: existing_of(r)["function_scores"]["sediment-continuity"].update(score=40))),
        ("score-as-text", changed_file(lambda r: existing_of(r)["function_scores"]["sediment-continuity"].update(score="8"))),
        ("score-a-fraction", changed_file(lambda r: existing_of(r)["function_scores"]["sediment-continuity"].update(score=7.5))),
        ("unknown-ids", changed_file(unknown_ids)),
        ("photo-not-embedded", changed_file(remote_photo)),
        ("photo-cut-short", changed_file(cut_photo)),
        ("no-delineation", changed_file(lambda r: r.update(delineation={}))),
        ("no-evidence", changed_file(lambda r: r["toolData"].update(evidence={}))),
        ("nothing-scored", changed_file(nothing_scored)),
        ("saved-before-the-rule-change", raw_file(lambda r: r.update(savedAt="2026-08-30T12:00:00Z"))),
        ("before-the-shared-format", legacy(light_text)),
    ]
    for name, text in problems:
        entry: dict = {"name": name, "text": text}
        try:
            entry["loadedDigest"] = digest(session.load(text))
            entry["refusal"] = None
        except assessment_file.AssessmentFileError as exc:
            entry["loadedDigest"] = None
            entry["refusal"] = str(exc)
        out["problems"].append(entry)
        print(f"problem {name}: " + (f"refused, {entry['refusal']!r}" if entry["refusal"] else "read"))

    (OUT / "review_ref.json").write_text(json.dumps(out, indent=1, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    for name, ref in out["files"].items():
        print(f"{name}: sha256 {ref['sha256'][:16]}, active {ref['active']}, "
              + ", ".join(f"{s['id']} {s['nScored']}/20 ECI {s['scored']['ecosystemConditionIndexRaw']!r}" for s in ref["scenarios"]))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
