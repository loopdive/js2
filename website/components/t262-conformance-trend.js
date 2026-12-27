/**
 * <t262-conformance-trend> — test262 pass-rate-over-time chart.
 *
 * Shared by the landing page (website/index.html) and the conformance report
 * (website/public/benchmarks/report.html), which each carried their own copy of
 * this logic — same history files, same point-building, two legends that had
 * already drifted apart.
 *
 *   <t262-conformance-trend
 *     scope="overall|overall+proposal|ES2015|…"
 *     runs-base="./benchmarks/results/runs"  directory holding the index files
 *     height="260">
 *   </t262-conformance-trend>
 *
 * The last scope (all of test262, #9306) has a line of its own: it starts at
 * the first run that measured staging and Intl, so no line mixes two totals.
 *
 * The main series is the backend the page shows (WasmGC, linear memory
 * or native, see t262-view-state.js): the thick white line with the gradient fill, the point
 * dots and the peak label. The other lanes are drawn behind it, without a link,
 * because no view shows them in detail (#9212):
 *   - the two other backends, dashed lines;
 *   - direct codegen, the older compiler path;
 *   - the JS host, retired on 2026-10-12 (#6979 S7-e). It ends there.
 * A lane is never substituted for another — a host curve under another label is
 * exactly the quietly-wrong number #4362 set out to kill — so a lane without a
 * measurement is absent from the plot and marked "not measured yet".
 * Each legend entry carries its lane's newest figure with the commit and date
 * of the run that measured it, because the lanes come from different runs.
 *
 * Requires <trend-chart> (components/trend-chart.js) to be loaded; the data is
 * applied via customElements.whenDefined so load order does not matter.
 */
import { T262_EDITION_SCOPE_RANK, t262IsEditionScope, t262NormalizeEditionLabel } from "./t262-charts.js";
import { es5IrCheckpoints } from "./t262-es5-checkpoints.js";

const CONFORMANCE_PROJECT_START = new Date("2026-02-27T00:00:00Z");
const MIN_RATE = 5;
const FROM_FIRST_RUN = { anchorAtProjectStart: false };

// One file per scope kind. The JS host has its own; the other lanes publish
// theirs under one name in separate folders (t262-view-state.js, dataUrl).
const RUNS_FILE = {
  overall: { host: "index.json", standalone: "standalone-index.json" },
  edition: { host: "editions-index.json", standalone: "standalone-editions-index.json" },
};

const BACKGROUND_LABEL = {
  direct: "Direct codegen (older compiler path)",
  host: "JS host, retired 2026-10-12",
};

// The JS-host test262 lane's last measurement day. Its frozen snapshot is
// still published (scripts/preserve-frozen-host-baseline.mjs), but no run
// after this date measured it, so the background series stops here instead of
// being carried forward to "now" as if it were still being measured.
export const T262_HOST_LANE_RETIRED_AT = new Date("2026-10-12T23:59:59Z");

const parseRunTimestamp = (value) => {
  const raw = String(value || "");
  if (!raw) return null;
  const isoDate = new Date(raw);
  if (Number.isFinite(isoDate.getTime())) return isoDate;
  const compact = raw.match(/^(\d{4})(\d{2})(\d{2})-(\d{2})(\d{2})(\d{2})$/);
  if (compact) {
    const [, y, m, d, hh, mm, ss] = compact;
    return new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}Z`);
  }
  return null;
};

const formatHistoryLabel = (date) =>
  `${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;

const runsCache = new Map();
// `source` names the lane whose history is read: a backend, or "direct".
export const t262FetchRuns = (url, source) => {
  const key = `${source}:${url}`;
  if (!runsCache.has(key)) {
    runsCache.set(
      key,
      (async () => {
        try {
          const data = await globalThis.t262ViewState.fetchData(url, "runs", source);
          return Array.isArray(data) ? data : null;
        } catch {
          return null;
        }
      })(),
    );
  }
  return runsCache.get(key);
};

/**
 * The point extractor for one lane's editions index at an edition scope. An
 * edition scope is CUMULATIVE (#3458): the selected edition plus every earlier
 * one, matching the js-host <t262-edition-bars> accumulation and the landing
 * page's standalone summary. Proposals / Unclassified buckets carry no rank and
 * never contribute.
 *
 * An edition-only entry (#7616, `scope: "edition"`: the merge queue measures
 * the current edition alone) holds that one edition, so it is a point only
 * where that edition is the whole cumulative sum: at its own scope, when no
 * full entry of the lane has an earlier edition.
 */
export function t262EditionScopeExtract(scope, runs) {
  const rankOf = (label) => T262_EDITION_SCOPE_RANK.get(t262NormalizeEditionLabel(label));
  const selectedRank = rankOf(scope);
  const through = (run, maxRank) => {
    let pass = 0;
    let total = 0;
    for (const entry of run.editions) {
      const raw = String(entry?.edition || "");
      if (!t262IsEditionScope(raw)) continue;
      const rank = rankOf(raw);
      if (typeof rank !== "number" || rank > maxRank) continue;
      pass += Number(entry.pass || 0);
      total += Number(entry.total || 0);
    }
    return { pass, total };
  };
  const editionAlone = (runs ?? []).every(
    (run) => run?.scope === "edition" || !Array.isArray(run?.editions) || through(run, selectedRank - 1).total === 0,
  );
  return (run) => {
    if (typeof selectedRank !== "number" || !Array.isArray(run?.editions)) return null;
    if (run.scope === "edition" && !(editionAlone && rankOf(run.edition) === selectedRank)) return null;
    const { pass, total } = through(run, selectedRank);
    if (total <= 0) return null;
    return { pass, total, timestampRaw: run.timestamp };
  };
}

/** A run's count of all of test262. A run from before staging and Intl were measured (#9306) has none. */
export const t262AllTestsExtract = (run) =>
  run?.summary?.by_category?.staging?.total > 0
    ? { pass: run.full_summary.pass, total: run.full_summary.total, timestampRaw: run.timestamp }
    : null;

// A checkpoint covers the whole cumulative ES5 scope of the WasmGC lane, so it
// is a point of that lane at that scope only.
export function t262BackendHistory(runs, extract, scope, backend) {
  const observations = (runs ?? []).map(extract);
  if (scope === "ES5" && backend === "wasmgc") {
    for (const { timestamp, pass, total } of es5IrCheckpoints) {
      observations.push({ timestampRaw: timestamp, pass, total });
    }
  }
  return t262BuildHistoryPoints(observations, (observation) => observation, FROM_FIRST_RUN);
}

/**
 * Turn a runs[] history array into chart points. `extract(run)` returns
 * `{ pass, total, timestampRaw }` or null to skip the run — that indirection is
 * what lets the same gap-filling / stale-endpoint / sparse-run handling serve
 * the overall history AND one ES edition's slice of an editions index.
 * A run below a pass rate of 5% is a broken run and is dropped.
 * `anchorAtProjectStart` starts the line at zero on the project's first day; a
 * lane whose history begins late turns it off, because a line at zero would
 * claim a measurement.
 * Returns null when there isn't enough real data to draw.
 */
export function t262BuildHistoryPoints(runs, extract, { anchorAtProjectStart = true } = {}) {
  if (!Array.isArray(runs)) return null;

  const extracted = runs
    .map((run) => extract(run))
    .filter((r) => r && Number(r.total ?? 0) > 1 && Number(r.pass ?? 0) >= 0)
    .map((r) => ({ pass: Number(r.pass || 0), total: Number(r.total || 0), timestampRaw: r.timestampRaw }))
    .sort((a, b) => {
      const ta = parseRunTimestamp(a.timestampRaw)?.getTime() ?? Number.POSITIVE_INFINITY;
      const tb = parseRunTimestamp(b.timestampRaw)?.getTime() ?? Number.POSITIVE_INFINITY;
      return ta - tb;
    });

  const rawPoints = extracted
    .map((run) => {
      const ts = String(run.timestampRaw || "");
      const date = parseRunTimestamp(ts);
      return {
        label: date ? formatHistoryLabel(date) : "",
        timestamp: ts,
        time: date?.getTime() ?? 0,
        pass: run.pass,
        total: run.total,
        rate: run.total > 0 ? (run.pass / run.total) * 100 : 0,
      };
    })
    .filter((point) => point.total > 0 && point.rate >= MIN_RATE);

  // A run whose corpus suddenly shrank by a quarter is a partial/aborted run,
  // not a conformance cliff — drop it rather than plotting the dive.
  const points = [];
  for (const point of rawPoints) {
    const prev = points.at(-1);
    if (prev && point.total < prev.total * 0.75) continue;
    points.push(point);
  }

  const firstPoint = points[0];
  if (anchorAtProjectStart && firstPoint?.timestamp) {
    const firstDate = new Date(firstPoint.timestamp);
    if (
      Number.isFinite(firstDate.getTime()) &&
      firstDate.getTime() - CONFORMANCE_PROJECT_START.getTime() > 12 * 60 * 60 * 1000
    ) {
      points.unshift({
        label: formatHistoryLabel(CONFORMANCE_PROJECT_START),
        timestamp: CONFORMANCE_PROJECT_START.toISOString(),
        time: CONFORMANCE_PROJECT_START.getTime(),
        pass: 0,
        total: 0,
        rate: 0,
      });
    }
  }

  // Hold the last measured value out to "now" when the newest run is stale, so
  // the line doesn't stop short and imply the project went quiet. A single
  // measurement is held out too: it needs a second point to be visible.
  const lastRun = extracted.at(-1);
  if (lastRun) {
    const ts = String(lastRun.timestampRaw || "");
    const lastRate = lastRun.total > 0 ? (lastRun.pass / lastRun.total) * 100 : 0;
    const lastDate = ts ? new Date(ts) : null;
    const now = new Date();
    if (
      Number.isFinite(lastRate) &&
      lastRate >= MIN_RATE &&
      lastDate instanceof Date &&
      Number.isFinite(lastDate.getTime()) &&
      (points.length === 1 || now.getTime() - lastDate.getTime() > 12 * 60 * 60 * 1000)
    ) {
      points.push({
        label: formatHistoryLabel(now),
        timestamp: now.toISOString(),
        time: now.getTime(),
        pass: lastRun.pass,
        total: lastRun.total,
        rate: lastRate,
      });
    }
  }

  if (points.length < 2) return null;
  return points;
}

/** The newest run a lane's `extract` accepts: its figure, commit and date, or null. */
export function t262LatestMeasurement(runs, extract) {
  let latest = null;
  for (const run of runs ?? []) {
    const { pass, total, timestampRaw } = extract(run) ?? {};
    const date = parseRunTimestamp(timestampRaw);
    if (!date || !(total > 1) || (latest && date <= latest.date)) continue;
    latest = { rate: (pass / total) * 100, sha: run.gitHash ?? run.baseline_sha, date };
  }
  return latest;
}

const measurementNote = ({ rate, sha, date }) =>
  `${rate.toFixed(1)}% · commit ${sha ? sha.slice(0, 8) : "unknown"} · ${date.toISOString().slice(0, 10)}`;

/**
 * Clip a lane's points at `endsAt`: drop everything later and, if anything was
 * dropped, hold the last kept value to exactly `endsAt` so the line ends on the
 * retirement date rather than at its last run. Returns null when fewer than
 * two points remain.
 */
export function t262ClipLaneAt(points, endsAt) {
  if (!Array.isArray(points)) return null;
  const end = endsAt instanceof Date ? endsAt.getTime() : Number(endsAt);
  if (!Number.isFinite(end)) return points;
  const kept = points.filter((point) => point.time <= end);
  const last = kept.at(-1);
  if (last && kept.length < points.length && last.time < end) {
    const date = new Date(end);
    kept.push({ ...last, label: formatHistoryLabel(date), timestamp: date.toISOString(), time: end });
  }
  return kept.length >= 2 ? kept : null;
}

/**
 * Interleave the lanes (`{ seriesKey: points }`) onto one x axis. A given
 * timestamp usually has a value for only one lane, so each lane's last known
 * value is carried forward across the other lanes' points (a step chart of a
 * cumulative measure — the rate holds until the next run says otherwise). A
 * lane stays null BEFORE its first run so <trend-chart> breaks the line instead
 * of drawing a fabricated leading segment, and null AFTER its `endsAt` date (a
 * retired lane is not carried forward to "now").
 */
export function t262MergeConformanceLanes(lanes, { endsAt = {} } = {}) {
  const byTime = new Map();
  for (const [key, points] of Object.entries(lanes)) {
    for (const point of points ?? []) {
      const existing = byTime.get(point.time) ?? {
        label: point.label,
        timestamp: point.timestamp,
        time: point.time,
      };
      existing[key] = point.rate;
      byTime.set(point.time, existing);
    }
  }

  const merged = [...byTime.values()].sort((a, b) => a.time - b.time);
  for (const key of Object.keys(lanes)) {
    const end = endsAt[key] instanceof Date ? endsAt[key].getTime() : null;
    let last = null;
    for (const point of merged) {
      if (end !== null && point.time > end) point[key] = null;
      else if (typeof point[key] === "number") last = point[key];
      else point[key] = last;
    }
  }
  return merged.length >= 2 ? merged : null;
}

class T262ConformanceTrend extends HTMLElement {
  static get observedAttributes() {
    return ["scope", "runs-base", "height"];
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._renderToken = 0;
    this._built = false;
  }

  connectedCallback() {
    this._build();
    this._queueRender();
  }

  attributeChangedCallback() {
    if (!this.isConnected) return;
    this._build();
    this._queueRender();
  }

  get scope() {
    return this.getAttribute("scope") || "overall";
  }

  _build() {
    if (this._built) return;
    this._built = true;
    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; }
        :host([hidden]) { display: none; }
        .chart { display: block; width: 100%; min-height: var(--t262-trend-min-height, 260px); }
        .chart[hidden] { display: none; }
        .legend {
          display: flex;
          flex-direction: column;
          gap: 8px;
          margin-top: 14px;
          font-family: var(--t262-trend-font-mono, monospace);
          font-size: var(--t262-trend-legend-size, 10px);
          color: var(--t262-trend-text-muted, rgba(255, 255, 255, 0.46));
          letter-spacing: 0.04em;
        }
        .item { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 8px; }
        /* The legend mirrors the weight and dashes of the lines, so the curves
           are told apart without a colour key. */
        .swatch { width: 18px; height: 0; border-top: 2px solid rgba(255, 255, 255, 0.9); }
        .item[data-lane="host"] .swatch {
          border-top-width: 1px;
          border-top-style: dashed;
          border-top-color: rgba(255, 255, 255, 0.5);
        }
        .item[data-lane="otherBackend"] .swatch {
          border-top-style: dashed;
          border-top-color: rgba(255, 255, 255, 0.75);
        }
        .item[data-lane="thirdBackend"] .swatch {
          border-top-width: 1.5px;
          border-top-style: dashed;
          border-top-color: rgba(255, 255, 255, 0.6);
        }
        .item[data-lane="direct"] .swatch {
          border-top-width: 1.5px;
          border-top-style: dotted;
          border-top-color: rgba(255, 255, 255, 0.65);
        }
        .item[data-lane="selected"] { color: var(--t262-trend-text, #fff); }
        .item[data-available="false"] { opacity: 0.4; }
        .note { font-size: 0.9em; letter-spacing: 0.02em; }
        .empty {
          font-family: var(--t262-trend-font-mono, monospace);
          font-size: var(--t262-trend-legend-size, 10px);
          color: var(--t262-trend-text-muted, rgba(255, 255, 255, 0.46));
        }
        .empty[hidden] { display: none; }
      </style>
      <trend-chart class="chart" mode="step" x-key="time"></trend-chart>
      <div class="empty" hidden>No measurement is available yet.</div>
      <div class="legend">
        ${["selected", "otherBackend", "thirdBackend", "direct", "host"]
          .map(
            (lane) =>
              `<span class="item" data-lane="${lane}"><span class="swatch"></span><span class="label"></span><span class="note"></span></span>`,
          )
          .join("")}
      </div>
    `;
    this._chart = this.shadowRoot.querySelector("trend-chart");
    this._empty = this.shadowRoot.querySelector(".empty");
  }

  _queueRender() {
    const token = ++this._renderToken;
    queueMicrotask(() => {
      if (token !== this._renderToken) return;
      this._render(token);
    });
  }

  async _render(token) {
    const base = (this.getAttribute("runs-base") || "./benchmarks/results/runs").replace(/\/$/, "");
    const scope = this.scope;
    const isAllScope = scope === "overall+proposal";
    const isOverallScope = !scope || scope === "overall" || isAllScope;
    const files = isOverallScope ? RUNS_FILE.overall : RUNS_FILE.edition;

    // One document shows one backend: the switch loads a new page.
    const { BACKENDS, DIRECT, read } = globalThis.t262ViewState;
    const selected = read().backend;
    const [second, third] = Object.keys(BACKENDS).filter((backend) => backend !== selected);
    const extractFor = (runs) =>
      isAllScope
        ? t262AllTestsExtract
        : isOverallScope
          ? // A backend's history row is its report's metadata, so its counts sit under `summary`.
            (run) => ({
              pass: run?.pass ?? run?.summary?.pass,
              total: run?.total ?? run?.summary?.total,
              timestampRaw: run?.timestamp,
            })
          : t262EditionScopeExtract(scope, runs);
    const loadLane = async (file, source, label, build) => {
      const runs = await t262FetchRuns(`${base}/${file}`, source);
      const extract = extractFor(runs);
      return { label, points: build(runs, extract), latest: t262LatestMeasurement(runs, extract) };
    };
    const loadBackend = (backend) =>
      loadLane(files.standalone, backend, BACKENDS[backend].label, (runs, extract) =>
        t262BackendHistory(runs, extract, scope, backend),
      );
    const [selectedLane, otherBackend, thirdBackend, direct, host] = await Promise.all([
      loadBackend(selected),
      loadBackend(second),
      loadBackend(third),
      loadLane(files.standalone, DIRECT, BACKGROUND_LABEL.direct, (runs, extract) =>
        t262BuildHistoryPoints(runs, extract, FROM_FIRST_RUN),
      ),
      loadLane(files.host, DIRECT, BACKGROUND_LABEL.host, (runs, extract) =>
        t262ClipLaneAt(t262BuildHistoryPoints(runs, extract), T262_HOST_LANE_RETIRED_AT),
      ),
    ]);
    if (token !== this._renderToken) return;

    const lanes = { selected: selectedLane, otherBackend, thirdBackend, direct, host };
    const points = t262MergeConformanceLanes(
      Object.fromEntries(Object.entries(lanes).map(([lane, { points }]) => [lane, points])),
      { endsAt: { host: T262_HOST_LANE_RETIRED_AT } },
    );
    for (const item of this.shadowRoot.querySelectorAll(".item")) {
      const { lane } = item.dataset;
      const { label, latest } = lanes[lane];
      item.dataset.available = String(!!latest);
      item.querySelector(".label").textContent = label;
      item.querySelector(".note").textContent = latest
        ? measurementNote(latest) +
          (scope === "ES5" && label === BACKENDS.wasmgc.label ? " (line includes development builds)" : "")
        : isAllScope && (lane === "direct" || lane === "host")
          ? "never measured on all of test262"
          : "not measured yet";
    }

    const height = this.getAttribute("height") || "260";
    this._chart.setAttribute("height", height);
    this.style.setProperty("--t262-trend-min-height", `${Number(height) || 260}px`);

    if (!points) {
      this._chart.hidden = true;
      this._empty.hidden = false;
      return;
    }
    this._empty.hidden = true;
    this._chart.hidden = false;

    // The selected backend is listed FIRST: <trend-chart> attaches its point
    // dots and peak label to seriesDef[0].
    const series = [
      { key: "selected", color: "#ffffff", fill: true },
      { key: "otherBackend", color: "#ffffff", lineWidth: 2, lineOpacity: 0.75, dasharray: "8 4" },
      { key: "thirdBackend", color: "#ffffff", lineWidth: 1.5, lineOpacity: 0.6, dasharray: "12 3 2 3" },
      { key: "direct", color: "#ffffff", lineWidth: 1.5, lineOpacity: 0.65, dasharray: "2 3" },
      { key: "host", color: "#ffffff", lineWidth: 1, lineOpacity: 0.5, dasharray: "3 3", background: true },
    ];
    this._chart.setAttribute("labels-key", "label");
    this._chart.setAttribute("series", JSON.stringify(series));

    const applyData = () => {
      if (token !== this._renderToken) return;
      this._chart.data = points;
    };
    if (customElements.get("trend-chart")) applyData();
    else
      customElements
        .whenDefined("trend-chart")
        .then(applyData)
        .catch(() => {});
  }
}

// `typeof customElements.get` is checked because t262-charts.js installs a
// bare `{ define() {} }` shim under Node so its pure helpers stay unit-testable
// (#1777) — importing this module there must not throw.
if (typeof customElements.get !== "function" || !customElements.get("t262-conformance-trend")) {
  customElements.define("t262-conformance-trend", T262ConformanceTrend);
}

export { T262ConformanceTrend };
