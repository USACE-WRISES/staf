/* SFARI field-review worksheet interactions.
 *
 * All edits go through Shiny.setInputValue (event priority) so the server keeps a
 * shadow copy for the live rollup while the dynamic panel re-renders only on
 * function switch (never on a keystroke/drag) — the same non-binding technique
 * EASI uses for its report overrides. Visual state (rating dropdown, score
 * number/band) is updated client-side so there is no round-trip flicker.
 *
 * In the STAF app SFARI shares the page with EASI and DEEP: this script acts only
 * on events inside SFARI's body (or outside every body, its dialogs) and posts to
 * SFARI's own inputs (staf/staf-ns.js).
 */
(function () {
  var TOOL = "sfari", NS = window.STAFNs;

  function body() { return NS.scope(NS.tool(TOOL)); }

  function send(id, payload) {
    if (window.Shiny && Shiny.setInputValue) {
      payload._t = Date.now();
      Shiny.setInputValue(NS.id(NS.tool(TOOL), id), payload, { priority: "event" });
    }
  }

  function bandOf(v) {
    if (v <= 5) return { label: "Non-Functioning", color: "#f5b5b5" };
    if (v <= 10) return { label: "Functioning-at-Risk", color: "#f5e7a6" };
    return { label: "Functioning", color: "#c8d9f2" };
  }

  // The score the server has for a slider, as text ("" for none). The web app's own: the browser reports
  // a change only when a drag ends on another value than it began on, so a drag away from where the
  // slider rests and back ended with none, and the card showed a score the server never got. The score
  // is sent when it differs from what the server has: at the change, and at the end of every gesture.
  function sentScore(sl, card) {
    if (sl._sent === undefined) sl._sent = card.classList.contains("unset") ? "" : String(parseInt(sl.getAttribute("value"), 10));
    return sl._sent;
  }
  function showScore(sl, card) {
    var num = card.querySelector(".sfari-fscore-num");
    var band = card.querySelector(".sfari-fscore-band");
    var v = parseInt(sl.value, 10), bd = bandOf(v);
    sentScore(sl, card);
    if (num) num.textContent = v;
    if (band) { band.textContent = bd.label; band.style.background = bd.color; }
    card.classList.remove("unset");
    var st = body().querySelector(".sfari-foot-score");
    if (st) { st.textContent = "scored"; st.classList.add("ok"); }
  }
  function sendScore(sl) {
    var card = sl.closest(".sfari-scorecard");
    if (!card || card.classList.contains("unset")) return;
    if (sentScore(sl, card) === sl.value) return;
    sl._sent = sl.value;
    send("fnscore_set", { fid: sl.dataset.fid, score: parseInt(sl.value, 10) });
  }
  function sendScores() {
    var b = body();
    if (!b) return;
    b.querySelectorAll(".sfari-fscore").forEach(sendScore);
  }

  document.addEventListener("click", function (e) {
    if (!NS.mine(e.target, TOOL)) return;
    // Step navigator (data-step) — one event, so the two steppers never collide on ids.
    var step = e.target.closest("[data-step]");
    if (step) { send("step_nav", { key: step.dataset.step }); return; }
    // A row's Scoring, Note and Photo buttons (and the score card's Note) belong to the shared
    // staf/metric-rows.js, the same in EASI, SFARI and DEEP.
    // The suggested rating's Use button -> set that rating in the metric's dropdown.
    var chip = e.target.closest(".sfari-suggest-chip");
    if (chip) {
      var lksel = body().querySelector('.sfari-likert-select[data-mid="' + cssEsc(chip.dataset.mid) + '"]');
      if (lksel) { lksel.value = chip.dataset.val; lksel.dispatchEvent(new Event("change", { bubbles: true })); }
      return;
    }
    // Desktop-metrics list popup.
    var dm = e.target.closest("[data-desktop-metrics]");
    if (dm) { send("desktop_metrics_evt", {}); return; }
    // Report: expand/collapse every discipline evidence expander at once.
    var rx = e.target.closest("[data-rep-expand]");
    if (rx) {
      var open = rx.dataset.repExpand === "1";
      document.querySelectorAll("#sfari-report details.sfari-rep-disc").forEach(function (dd) { dd.open = open; });
      return;
    }
    // Accept the suggested 0-15 function score -> move the slider + commit.
    var acc = e.target.closest(".sfari-accept");
    if (acc) {
      var fid = acc.dataset.fid, val = Math.round(parseFloat(acc.dataset.val));
      var sl = body().querySelector('.sfari-fscore[data-fid="' + cssEsc(fid) + '"]');
      if (sl) { sl.value = val; sl.dispatchEvent(new Event("input", { bubbles: true }));
                sl.dispatchEvent(new Event("change", { bubbles: true })); }
      return;
    }
    // Clear the function's score (the web app's own: a slider cannot be moved back to no score).
    // The card reads as not scored again, as the server draws it, and the server forgets the score.
    var clr = e.target.closest(".sfari-fscore-clear");
    if (clr) {
      var ccard = clr.closest(".sfari-scorecard");
      // (pressed from the keyboard, the slider takes the focus the hidden button gives up. After a
      // mouse click it does not: an arrow key would then score the function again, with nothing to
      // show that the slider had the keyboard.)
      var byKeys = false;
      try { byKeys = clr.matches(":focus-visible"); } catch (err) { byKeys = false; }
      if (ccard) {
        var cnum = ccard.querySelector(".sfari-fscore-num");
        var cband = ccard.querySelector(".sfari-fscore-band");
        var csl = ccard.querySelector(".sfari-fscore");
        if (cnum) cnum.textContent = "–";
        if (cband) { cband.textContent = "Not scored yet"; cband.style.background = "#e7ebf1"; }
        ccard.classList.add("unset");
        if (csl) { csl.value = 8; csl._sent = ""; }
        if (csl && byKeys) csl.focus(); else clr.blur();
        var cst = body().querySelector(".sfari-foot-score");
        if (cst) { cst.textContent = "score needed"; cst.classList.remove("ok"); }
      }
      send("fnscore_clear", { fid: clr.dataset.fid });
      return;
    }
    // Open the report modal.
    var rep = e.target.closest("[data-report]");
    if (rep) { send("open_report_evt", {}); return; }
    // Cross-section hydraulics popup.
    var xs = e.target.closest("[data-xs]");
    if (xs) { send("xs_open_evt", { fid: xs.dataset.xs }); return; }
    var xsa = e.target.closest("[data-xs-attach]");
    if (xsa) { send("xs_attach_evt", {}); return; }
    // Prev / Next / jump navigation. "Done" on the last function opens the report; every
    // other move also scrolls the panel back to the top of the new function.
    var nav = e.target.closest("[data-nav]");
    if (nav) {
      var d = parseInt(nav.dataset.nav, 10);
      var active = body().querySelector(".sfari-nav-fn.active");
      var lastIdx = body().querySelectorAll(".sfari-nav-fn").length - 1;
      if (d === 1 && active && parseInt(active.dataset.idx, 10) === lastIdx) {
        send("open_report_evt", {});
      } else {
        scrollPanelTop();
        send("nav_move", { d: d });
      }
      return;
    }
    var jump = e.target.closest(".sfari-nav-fn");
    if (jump && jump.dataset.idx !== undefined) {
      scrollPanelTop();
      send("nav_jump", { i: parseInt(jump.dataset.idx, 10) });
      return;
    }
    // Remove a metric photo.
    var prm = e.target.closest(".sfari-photo-rm");
    if (prm) {
      var prow = prm.closest(".staf-metric");
      var pw = prm.closest(".sfari-thumb-wrap"); if (pw) pw.remove();
      syncRow(prow);
      send("metric_photo_remove", { mid: prm.dataset.mid, id: prm.dataset.id });
      return;
    }
  });

  document.addEventListener("input", function (e) {
    if (!NS.mine(e.target, TOOL)) return;
    var sl = e.target.closest(".sfari-fscore");
    if (sl) {
      var card = sl.closest(".sfari-scorecard");
      if (card) showScore(sl, card);
      return;
    }
    var ta = e.target.closest(".sfari-metric-note");
    if (ta) { debounce(ta, function () { send("metric_note_set", { mid: ta.dataset.mid, note: ta.value }); }); return; }
    var fn = e.target.closest(".sfari-fn-note");
    if (fn) { debounce(fn, function () { send("fn_note_set", { fid: fn.dataset.fid, note: fn.value }); }); return; }
  });

  // The end of a gesture on a slider: what the card shows is what the server has. A press on the handle of
  // an unscored slider, which ends where the handle rests (the browser reports nothing: the value did not
  // move), gives that score. Only on the handle: a tap elsewhere on the track moves the handle where the
  // browser moves it (and is scored there by the change), and where it does not (some touch browsers),
  // nothing is scored, as before. "On the handle" is as wide as the presses a browser rounds to the
  // score the handle rests at: on a wide slider a press just beside the handle moves nothing either.
  // (only a press that began on that slider, with the main button: a drag from elsewhere that ends over
  // it, or another button, scores nothing)
  function onHandle(sl, x) {
    var r = sl.getBoundingClientRect();
    var min = parseFloat(sl.min) || 0, max = parseFloat(sl.max) || 15, v = parseFloat(sl.value);
    if (!(max > min) || isNaN(v) || typeof x !== "number") return false;
    // (the middle of a 16 px handle along the track; around it a finger's width, or half a score's
    // width of track where that is more)
    var at = r.left + 8 + (r.width - 16) * (v - min) / (max - min);
    return Math.abs(x - at) <= Math.max(16, (r.width - 16) / (max - min) / 2);
  }
  var pressed = null;
  document.addEventListener("pointerdown", function (e) {
    var sl = e.target && e.target.closest ? e.target.closest(".sfari-fscore") : null;
    pressed = sl && e.button === 0 && NS.mine(sl, TOOL) ? sl : null;
  });
  document.addEventListener("pointerup", function (e) {
    var sl = e.target && e.target.closest ? e.target.closest(".sfari-fscore") : null;
    if (sl && sl === pressed) {
      var card = sl.closest(".sfari-scorecard");
      if (card && card.classList.contains("unset") && onHandle(sl, e.clientX)) showScore(sl, card);
    }
    pressed = null;
    sendScores();
  });
  // (a touch that turns into a scroll ends with no pointerup: nothing is scored by it, and a score the
  // card already shows is still sent; so is one when the slider loses the keyboard)
  document.addEventListener("pointercancel", function () { pressed = null; sendScores(); });
  document.addEventListener("keyup", function (e) {
    if (e.target && e.target.closest && e.target.closest(".sfari-fscore")) sendScores();
  });
  document.addEventListener("focusout", function (e) {
    if (e.target && e.target.closest && e.target.closest(".sfari-fscore")) sendScores();
  });

  document.addEventListener("change", function (e) {
    if (!NS.mine(e.target, TOOL)) return;
    // Likert rating dropdown — empty value clears the rating.
    var lk = e.target.closest(".sfari-likert-select");
    if (lk) {
      lk.classList.toggle("set", !!lk.value);
      send("likert_set", { mid: lk.dataset.mid, val: lk.value });
      updateRatedCount();
      return;
    }
    var sl = e.target.closest(".sfari-fscore");
    if (sl) { sendScore(sl); return; }
    // Metric photo(s) chosen -> downscale, add thumbnail client-side, persist to server.
    var photo = e.target.closest(".sfari-photo");
    if (photo) {
      var pmid = photo.dataset.mid;
      var metricEl = photo.closest(".staf-metric");
      var strip = metricEl ? metricEl.querySelector(".sfari-photos") : null;
      var files = Array.prototype.slice.call(photo.files || []);
      var used = strip ? strip.querySelectorAll(".sfari-thumb-wrap").length : 0;
      files.forEach(function (file, i) {
        if (used + i >= 6 || !/^image\//.test(file.type)) return;
        downscale(file, 1024, function (uri) {
          if (!uri) return;
          var id = "p" + Date.now() + "-" + Math.round(Math.random() * 1e6);
          if (strip) strip.insertBefore(thumbEl(pmid, id, uri), strip.querySelector(".sfari-photo-btn"));
          syncRow(metricEl);
          send("metric_photo_add", { mid: pmid, id: id, uri: uri });
        });
      });
      photo.value = "";
      return;
    }
  });

  // Live "N of M rated" counter in the section label (the panel is isolated server-side, so
  // it does not re-render on each rating — update it client-side instead).
  function updateRatedCount() {
    var groups = body().querySelectorAll(".sfari-fnpanel .sfari-likert-select");
    var rated = 0;
    groups.forEach(function (g) { if (g.value) rated++; });
    var el = body().querySelector(".sfari-sec-count");
    if (el) el.textContent = rated + " of " + groups.length + " rated";
    var foot = body().querySelector(".sfari-foot-rated");
    if (foot) foot.textContent = rated + "/" + groups.length + " rated";
  }

  // The photo button's count follows the strip (staf/metric-rows.js owns the button).
  function syncRow(row) { if (row && window.STAFMetricRows) window.STAFMetricRows.sync(row); }

  function scrollPanelTop() {
    var p = body().querySelector(".sfari-fnpanel");
    if (p) p.scrollTop = 0;
  }

  function debounce(el, fn) { clearTimeout(el._deb); el._deb = setTimeout(fn, 350); }
  function cssEsc(s) { return (window.CSS && CSS.escape) ? CSS.escape(s) : s.replace(/"/g, '\\"'); }

  // Downscale an image file to <= maxDim on its longest side, JPEG data-URI.
  function downscale(file, maxDim, cb) {
    var reader = new FileReader();
    reader.onload = function (e) {
      var img = new Image();
      img.onload = function () {
        var scale = Math.min(1, maxDim / Math.max(img.width, img.height));
        var cw = Math.max(1, Math.round(img.width * scale)), ch = Math.max(1, Math.round(img.height * scale));
        var c = document.createElement("canvas"); c.width = cw; c.height = ch;
        c.getContext("2d").drawImage(img, 0, 0, cw, ch);
        try { cb(c.toDataURL("image/jpeg", 0.82)); } catch (err) { cb(null); }
      };
      img.onerror = function () { cb(null); };
      img.src = e.target.result;
    };
    reader.onerror = function () { cb(null); };
    reader.readAsDataURL(file);
  }

  function thumbEl(mid, id, uri) {
    var wrap = document.createElement("span");
    wrap.className = "sfari-thumb-wrap"; wrap.dataset.id = id; wrap.dataset.mid = mid;
    var img = document.createElement("img"); img.className = "sfari-thumb"; img.src = uri; wrap.appendChild(img);
    var rm = document.createElement("button");
    rm.className = "sfari-photo-rm"; rm.type = "button"; rm.textContent = "×";
    rm.dataset.id = id; rm.dataset.mid = mid; wrap.appendChild(rm);
    return wrap;
  }
})();
