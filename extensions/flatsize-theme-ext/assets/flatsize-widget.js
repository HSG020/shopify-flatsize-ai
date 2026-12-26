/*! FlatSize AI Storefront Widget — vanilla JS, zero dependencies, < 6KB gzip */
(function () {
  "use strict";

  var CM_PER_IN = 2.54;
  var LBS_PER_KG = 2.20462262;
  var UNIT_SUFFIX_RE = /\s*(cm|in|inch|inches|kg|lbs)\s*$/i;
  var NUMBER_RE = /(\d+(?:\.\d+)?)/g;

  function formatNumber(value, precision) {
    var factor = Math.pow(10, precision);
    var rounded = Math.round(value * factor) / factor;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(precision);
  }

  /**
   * Convert a single value or range (e.g. "92-96", "36~38", "<60", "100+")
   * between metric (cm/kg) and imperial (in/lbs).
   */
  function convertValue(raw, fromUnit, targetUnit, precision) {
    if (raw == null) return "-";
    var text = String(raw).trim();
    if (!text || text === "-") return "-";
    if (!fromUnit || fromUnit === "none") return text;

    var toImperial = targetUnit === "in";
    var factor = 1;
    if (fromUnit === "cm" && toImperial) factor = 1 / CM_PER_IN;
    else if (fromUnit === "in" && !toImperial) factor = CM_PER_IN;
    else if (fromUnit === "kg" && toImperial) factor = LBS_PER_KG;
    else if (fromUnit === "lbs" && !toImperial) factor = 1 / LBS_PER_KG;

    var clean = text.replace(UNIT_SUFFIX_RE, "").trim();
    if (factor === 1) return clean;
    var digits = typeof precision === "number" ? precision : 1;
    return clean.replace(NUMBER_RE, function (m) {
      var n = parseFloat(m);
      return Number.isFinite(n) ? formatNumber(n * factor, digits) : m;
    });
  }

  function displayUnitLabel(fromUnit, targetUnit) {
    var toImperial = targetUnit === "in";
    if (fromUnit === "cm" || fromUnit === "in") return toImperial ? "in" : "cm";
    if (fromUnit === "kg" || fromUnit === "lbs") return toImperial ? "lbs" : "kg";
    return fromUnit;
  }

  function parseRangeCenter(raw) {
    if (raw == null) return null;
    var matches = String(raw).match(NUMBER_RE);
    if (!matches || !matches.length) return null;
    var first = parseFloat(matches[0]);
    var second = matches.length >= 2 ? parseFloat(matches[1]) : first;
    if (!Number.isFinite(first) || !Number.isFinite(second)) return null;
    return matches.length >= 2 ? (first + second) / 2 : first;
  }

  function toMetricValue(value, unit) {
    if (value == null) return null;
    if (unit === "in") return value * CM_PER_IN;
    if (unit === "lbs") return value / LBS_PER_KG;
    return value;
  }

  /**
   * Deterministic weighted asymmetric distance matcher.
   * Prefers body measurements when provided; slightly favors sizing up over too tight.
   */
  function recommendSize(chart, input) {
    if (!chart || !Array.isArray(chart.columns) || !Array.isArray(chart.rows) || !chart.rows.length) {
      return null;
    }

    var cols = chart.columns.filter(function (c) { return c.kind !== "size_label"; });
    var weights = { chest: 0.4, waist: 0.35, hip: 0.3, foot_length: 0.4, weight: 0.25, height: 0.2 };
    var prefShift = input.preference === "slim" ? -0.35 : input.preference === "loose" ? 0.45 : 0;

    var hasBody = input.chestCm != null || input.waistCm != null || input.hipCm != null;
    var best = null;

    for (var r = 0; r < chart.rows.length; r++) {
      var row = chart.rows[r];
      var score = 0;
      var totalWeight = 0;

      for (var c = 0; c < cols.length; c++) {
        var col = cols[c];
        var target = null;
        if (col.kind === "chest") target = input.chestCm;
        else if (col.kind === "waist") target = input.waistCm;
        else if (col.kind === "hip") target = input.hipCm;
        else if (col.kind === "height" && !hasBody) target = input.heightCm;
        else if (col.kind === "weight" && !hasBody) target = input.weightKg;

        if (target == null || !Number.isFinite(target) || target <= 0) continue;
        var cellMetric = toMetricValue(parseRangeCenter(row.values ? row.values[c] : null), col.unit);
        if (cellMetric == null || cellMetric <= 0) continue;

        var w = weights[col.kind] || 0.1;
        var diff = (cellMetric - target) / target;
        var penalty = diff < 0 ? diff * 1.35 : diff * 0.9;
        score += w * Math.abs(penalty);
        totalWeight += w;
      }

      var distance = totalWeight > 0 ? score / totalWeight : Infinity;
      if (!best || distance < best.distance) {
        best = { idx: r, sizeLabel: row.sizeLabel, distance: distance };
      }
    }

    if (!best || !Number.isFinite(best.distance)) return null;
    var shiftedIdx = Math.min(chart.rows.length - 1, Math.max(0, Math.round(best.idx + prefShift)));
    var recommended = chart.rows[shiftedIdx];
    var confidence = Math.max(0.45, Math.min(0.98, 1 - best.distance * 4));

    return {
      recommendedSize: recommended.sizeLabel,
      alternativeSize: shiftedIdx !== best.idx ? best.sizeLabel : null,
      confidence: Math.round(confidence * 100) / 100,
    };
  }

  function applyUnit(panel, targetUnit, convertInputs) {
    var prevUnit = panel.getAttribute("data-fs-unit") || "cm";
    panel.setAttribute("data-fs-unit", targetUnit);

    var buttons = panel.querySelectorAll("[data-fs-unit-btn]");
    for (var i = 0; i < buttons.length; i++) {
      var active = buttons[i].getAttribute("data-fs-unit-btn") === targetUnit;
      buttons[i].setAttribute("aria-pressed", active ? "true" : "false");
    }

    var unitTags = panel.querySelectorAll("[data-fs-th-unit]");
    for (var j = 0; j < unitTags.length; j++) {
      var base = unitTags[j].getAttribute("data-fs-th-unit");
      unitTags[j].textContent = "(" + displayUnitLabel(base, targetUnit) + ")";
    }

    var cells = panel.querySelectorAll("td[data-fs-raw]");
    for (var k = 0; k < cells.length; k++) {
      var cell = cells[k];
      cell.textContent = convertValue(
        cell.getAttribute("data-fs-raw"),
        cell.getAttribute("data-fs-unit"),
        targetUnit,
        1
      );
    }

    var hLabel = panel.querySelector("[data-fs-height-label]");
    var wLabel = panel.querySelector("[data-fs-weight-label]");
    var hInput = panel.querySelector('input[name="height"]');
    var wInput = panel.querySelector('input[name="weight"]');
    var isImperial = targetUnit === "in";

    if (hLabel) hLabel.textContent = isImperial ? "Height (in)" : "Height (cm)";
    if (wLabel) wLabel.textContent = isImperial ? "Weight (lbs)" : "Weight (kg)";

    if (hInput) {
      hInput.min = isImperial ? "16" : "40";
      hInput.max = isImperial ? "95" : "240";
      hInput.placeholder = isImperial ? "68" : "172";
    }
    if (wInput) {
      wInput.min = isImperial ? "45" : "20";
      wInput.max = isImperial ? "770" : "350";
      wInput.placeholder = isImperial ? "145" : "66";
    }

    if (convertInputs && prevUnit !== targetUnit) {
      if (hInput && hInput.value) {
        var hVal = parseFloat(hInput.value);
        if (Number.isFinite(hVal)) {
          hInput.value = formatNumber(isImperial ? hVal / CM_PER_IN : hVal * CM_PER_IN, 1);
        }
      }
      if (wInput && wInput.value) {
        var wVal = parseFloat(wInput.value);
        if (Number.isFinite(wVal)) {
          wInput.value = formatNumber(isImperial ? wVal * LBS_PER_KG : wVal / LBS_PER_KG, 1);
        }
      }
    }
  }

  function bindLightDismissFallback(dialog) {
    if ("closedBy" in HTMLDialogElement.prototype) return;
    var pressedOutside = false;
    function isOutside(event) {
      var rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    }
    dialog.addEventListener("pointerdown", function (event) {
      pressedOutside = isOutside(event);
    });
    dialog.addEventListener("pointerup", function (event) {
      if (pressedOutside && isOutside(event)) dialog.close();
      pressedOutside = false;
    });
  }

  function bindPanel(panel) {
    if (panel.getAttribute("data-fs-bound") === "1") return;
    panel.setAttribute("data-fs-bound", "1");

    var chart = null;
    var jsonNode = panel.querySelector("[data-fs-json]");
    if (jsonNode && jsonNode.textContent) {
      try {
        chart = JSON.parse(jsonNode.textContent);
      } catch (_err) {
        chart = null;
      }
    }

    var defaultUnit = panel.getAttribute("data-fs-unit") === "in" ? "in" : "cm";
    applyUnit(panel, defaultUnit, false);

    panel.addEventListener("click", function (event) {
      var btn = event.target.closest("[data-fs-unit-btn]");
      if (!btn || !panel.contains(btn)) return;
      var unit = btn.getAttribute("data-fs-unit-btn") === "in" ? "in" : "cm";
      applyUnit(panel, unit, true);
    });

    var form = panel.querySelector("[data-fs-rec]");
    var output = panel.querySelector("[data-fs-rec-result]");
    if (!form || !output) return;

    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var unit = panel.getAttribute("data-fs-unit") === "in" ? "in" : "cm";
      var hRaw = parseFloat(form.elements.height && form.elements.height.value);
      var wRaw = parseFloat(form.elements.weight && form.elements.weight.value);
      var preference = (form.elements.preference && form.elements.preference.value) || "regular";

      var heightCm = Number.isFinite(hRaw) && hRaw > 0 ? (unit === "in" ? hRaw * CM_PER_IN : hRaw) : null;
      var weightKg = Number.isFinite(wRaw) && wRaw > 0 ? (unit === "in" ? wRaw / LBS_PER_KG : wRaw) : null;

      var rows = panel.querySelectorAll("[data-fs-size-row]");
      for (var i = 0; i < rows.length; i++) rows[i].classList.remove("is-recommended");

      if (heightCm == null && weightKg == null) {
        output.textContent = "Enter height or weight to get a recommendation.";
        return;
      }

      var result = recommendSize(chart, { heightCm: heightCm, weightKg: weightKg, preference: preference });
      if (!result) {
        output.textContent = "No matching measurement columns for automatic recommendation.";
        return;
      }

      for (var j = 0; j < rows.length; j++) {
        if (rows[j].getAttribute("data-fs-size-row") === result.recommendedSize) {
          rows[j].classList.add("is-recommended");
          if (typeof rows[j].scrollIntoView === "function") {
            rows[j].scrollIntoView({ block: "nearest", behavior: "smooth" });
          }
        }
      }

      var pct = Math.round(result.confidence * 100);
      output.textContent = "";
      var label = document.createTextNode("Recommended: ");
      var strong = document.createElement("strong");
      strong.textContent = result.recommendedSize;
      var tail = document.createTextNode(
        " (" + pct + "% match" + (result.alternativeSize ? ", base " + result.alternativeSize : "") + ")"
      );
      output.appendChild(label);
      output.appendChild(strong);
      output.appendChild(tail);
    });
  }

  function init(scope) {
    var root = scope || document;
    var panels = root.querySelectorAll("[data-fs-panel]");
    for (var i = 0; i < panels.length; i++) bindPanel(panels[i]);

    var dialogs = root.querySelectorAll("[data-fs-dialog]");
    for (var j = 0; j < dialogs.length; j++) {
      var dialog = dialogs[j];
      if (dialog.getAttribute("data-fs-bound") === "1") continue;
      dialog.setAttribute("data-fs-bound", "1");
      bindLightDismissFallback(dialog);
      dialog.addEventListener("close", function () {
        this.returnValue = "";
      });
    }

    var triggers = root.querySelectorAll("[data-fs-open]");
    for (var k = 0; k < triggers.length; k++) {
      var trigger = triggers[k];
      if (trigger.getAttribute("data-fs-bound") === "1") continue;
      trigger.setAttribute("data-fs-bound", "1");
      trigger.addEventListener("click", function () {
        var targetId = this.getAttribute("data-fs-open");
        var target = targetId ? document.getElementById(targetId) : null;
        if (target && typeof target.showModal === "function" && !target.open) {
          target.showModal();
        }
      });
    }
  }

  var api = { init: init, convertValue: convertValue, recommendSize: recommendSize };
  if (typeof window !== "undefined") {
    window.FlatSizeWidget = api;
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", function () { init(document); });
    } else {
      init(document);
    }
    document.addEventListener("shopify:section:load", function (event) {
      init(event.target || document);
    });
  }
  if (typeof globalThis !== "undefined") {
    globalThis.__FlatSizeWidget = api;
  }
})();
