// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10067) Exercise the real shadow DOM, including the edition filter and both input modes.
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { afterEach, expect, it } from "vitest";

const script = readFileSync(new URL("../website/components/npm-compat-chart.js", import.meta.url), "utf8");
const windows: JSDOM[] = [];
afterEach(() => {
  for (const dom of windows.splice(0)) dom.window.close();
});

const measured = { status: "measured", wasmUs: 5, nodeUs: 2, ratio: 0.4 };
const failed = { status: "compile-error", diagnostic: "import(fileURL.href) reads an export with no Prepared home" };
const ok = { passed: 3, total: 3 };
function page(packages: object[], history: object = {}) {
  const dom = new JSDOM("<!doctype html><body></body>", { runScripts: "outside-only" });
  windows.push(dom);
  dom.window.eval(script);
  const el = dom.window.document.createElement("npm-compat-chart") as HTMLElement & {
    _render(data: unknown, history: object): void;
  };
  dom.window.document.body.append(el);
  el._render(
    {
      generatedAt: "2026-12-27T00:00:00Z",
      packages: packages.map((data, i) => ({
        name: "pkg-" + i,
        version: "1.0",
        entryFile: "index.js",
        compile: { success: true },
        validation: { validates: true },
        ...data,
      })),
    },
    history,
  );
  const root = el.shadowRoot!;
  const text = (selector: string) => root.querySelector(selector)?.textContent?.replace(/\s+/g, " ").trim();
  return { dom, root, text };
}

it("keeps all three dynamic speed ratios beside one another when adding static results", () => {
  // The median of paired ratios need not equal the ratio of the two median times.
  const lanes = {
    nativeDynamic: { ...measured, wasmUs: 1, ratio: 1.95 },
    standaloneDynamic: measured,
    linearDynamic: { ...measured, wasmUs: 8, ratio: 0.25 },
    standalone: { ...measured, ratio: 3 },
  };
  const { root, text } = page([{ perf: { lanes } }]);
  const columns = (selector: string) =>
    Array.from(root.querySelectorAll(".speed-factor " + selector), (element) => element.textContent);
  expect(columns("th[scope=col]")).toEqual(["Native", "WasmGC", "Linear"]);
  expect(columns("tbody td")).toEqual(["1.95×", "0.4×", "0.25×"]);
  expect(text(".standalone-dynamic-chart .chart-legend")).toMatch(
    /Native 1.95× faster.*WasmGC 2.5× slower.*Linear memory 4× slower/,
  );
  expect(text(".standalone-dynamic-chart .lane-detail")).toContain("Native 1 µs · Node 2 µs");
  root.querySelector<HTMLButtonElement>('[data-precompilation-value="on"]')!.click();
  expect(columns("tbody td")).toEqual(["1.95×", "0.4×", "0.25×"]);
  expect(text(".speed-factor tfoot")).toContain("WasmGC · static input 3×");
});

it("separates missing and failed columns from dated results and excludes previous speeds from current counts", () => {
  const lanes = { standaloneDynamic: measured, linearDynamic: { ...failed, ratio: 5 } };
  const previous = { nativeDynamic: measured, linearDynamic: measured };
  const { root, text } = page([{ perf: { lanes } }, { perf: { lanes: previous }, refresh: { status: "stale" } }], {
    runs: [{ generatedAt: "2026-12-01T10:00:00Z", packages: { "pkg-0": { linear: { dynamic: 3 } } } }],
  });
  expect(text(".speed-native-dynamic")).toBe("Not measured");
  expect(text(".speed-linear-dynamic")).toBe("Unresolved dynamic import");
  expect(text(".standalone-dynamic-chart .chart-legend")).toContain("Linear memory 3× faster · history at 2026-12-01");
  expect(text(".coverage")).toContain("0/2 Native speed (+1 previous)");
  expect(text(".coverage")).toContain("1/2 WasmGC speed");
  expect(text(".coverage")).toContain("0/2 Linear speed (+1 previous)");
  const stale = root.querySelectorAll(".card")[1];
  expect(stale.querySelector("caption")?.textContent).toBe("Previous dynamic speed vs Node");
  expect(stale.querySelector(".speed-native-dynamic")?.textContent).toBe("0.4×");
  expect(stale.querySelector("svg")).toBeNull();
});

it("distinguishes a blocked API and both failed benchmarks from passing utility tests", () => {
  const { root, text } = page([
    {
      tests: { ...ok, packageApiWorkload: { status: "blocked", reason: "heap out of memory <img src=x>" } },
      perf: {
        lanes: {
          standaloneDynamic: failed,
          standalone: { status: "compile-error", diagnostic: "exceeded the 120000ms budget" },
        },
      },
    },
  ]);
  expect(text(".rows")).toContain("3/3");
  expect(text(".rows")).toContain("API check");
  expect(text(".rows")).toContain("Memory limit reached");
  expect(text(".standalone-dynamic-chart")).toContain("Unresolved dynamic import");
  expect(text(".standalone-precompiled-chart")).toContain("Time limit reached");
  expect(root.querySelector(".card img, .chart-empty svg")).toBeNull();
  expect(text(".speed-factor")).not.toContain("×");
});

it("shows TypeScript's compiler cases, or why there are none", () => {
  const { text } = page([
    { name: "typescript", tests: { ...ok, compilerCases: { passed: 13690, total: 13690, nativeFailed: 25 } } },
  ]);
  expect(text(".rows")).toContain("13690/13690 gave the release's own results, 25 that fail in Node too left out");
  const reason = "the runner exceeded the 5400000ms budget";
  const stopped = page([{ name: "typescript", tests: { ...ok, compilerCases: { status: "blocked", reason } } }]);
  expect(stopped.text(".rows")).toContain("Time limit reached");
});

it("keeps historical ratios dated and separate from the latest outcome", () => {
  const { text } = page(
    [
      {
        tests: { ...ok, packageApiWorkload: { passed: 1, total: 2 } },
        perf: { lanes: { standaloneDynamic: { ...failed, ratio: 0.99 }, standalone: measured } },
      },
    ],
    { runs: [{ generatedAt: "2026-12-01T10:00:00Z", packages: { "pkg-0": { standalone: { dynamic: 0.25 } } } }] },
  );
  expect(text(".rows")).toContain("1/2 matched Node");
  expect(text(".standalone-dynamic-chart .chart-legend")).toMatch(/history at .*2026/);
  expect(text(".standalone-dynamic-chart .lane-detail")).toContain("Unresolved dynamic import");
  expect(text(".standalone-precompiled-chart")).toContain("Wasm 5 µs · Node 2 µs");
  expect(text(".coverage")).toContain("0/1 WasmGC speed");
  expect(text(".coverage")).toContain("1/1 static speed");
});

it("hides Acorn's obsolete static speed without losing either backend's dynamic history", () => {
  const standalone = {
    status: "skipped",
    inputMode: "compile-time-static",
    reason: "Acorn self-parse requires external runtime input. Static evaluation is disabled.",
  };
  const acorn = { standalone: { static: 37, dynamic: 0.25 }, linear: { dynamic: 0.5 } };
  const { text } = page(
    [{ name: "acorn", perf: { lanes: { standalone, standaloneDynamic: measured, linearDynamic: measured } } }],
    { runs: [{ generatedAt: "2026-12-01T10:00:00Z", packages: { acorn } }] },
  );
  expect.soft(text(".speed-standalone-static")).toBe("Runtime input required");
  expect.soft(text(".standalone-precompiled-chart")).toContain("Runtime input required");
  expect.soft(text(".standalone-precompiled-chart svg")).not.toContain("37× faster");
  expect.soft(text(".standalone-precompiled-chart .chart-legend")).not.toContain("37× faster");
  for (const chart of [".standalone-dynamic-chart", ".standalone-precompiled-chart"]) {
    expect(text(chart + " svg")).toMatch(/WasmGC · [^·]+ · 4× slower/);
    expect(text(chart + " svg")).toMatch(/Linear memory · [^·]+ · 2× slower/);
  }
  expect(text(".coverage")).toContain("0/1 static speed");
});

it("keeps dated static history for ordinary skips without showing the raw reason", () => {
  const standalone = { status: "skipped", reason: "lane not selected <img src=x>" };
  const { root, text } = page([{ name: "acorn", perf: { lanes: { standalone } } }], {
    runs: [{ generatedAt: "2026-12-01T10:00:00Z", packages: { acorn: { standalone: { static: 37 } } } }],
  });
  expect(text(".speed-standalone-static")).toBe("Skipped");
  expect(text(".standalone-precompiled-chart .chart-legend")).toMatch(/37× faster · history at .*2026/);
  expect(text(".card")).not.toContain("lane not selected");
  expect(root.querySelector(".card img")).toBeNull();
});

it.each([
  ["host-import-error", "Host imports required"],
  ["validation-error", "Wasm validation failed"],
])("explains %s in the card and chart without exposing diagnostics", (status, label) => {
  const lane = { status, diagnostic: "internal detail <img src=x>", ratio: 0.99 };
  const { root, text } = page([{ perf: { lanes: { standaloneDynamic: lane, standalone: lane } } }]);
  expect(text(".speed-standalone-dynamic")).toBe(label);
  expect(text(".speed-standalone-static")).toBe(label);
  expect(text(".standalone-dynamic-chart")).toContain(label);
  expect(text(".standalone-precompiled-chart")).toContain(label);
  expect(text(".card")).not.toContain("internal detail");
  expect(root.querySelector(".card img, .chart-empty svg")).toBeNull();
  expect(text(".coverage")).toContain("0/1 WasmGC speed");
  expect(text(".coverage")).toContain("0/1 static speed");
});

it("updates the counts when filtering, excluding stale, missing and unscored results", () => {
  const perf = { lanes: { standaloneDynamic: measured } };
  const { dom, root, text } = page([
    { tests: ok, perf, esEdition: { required: 5, requiredLabel: "ES5" } },
    { tests: ok, perf, refresh: { status: "stale" } },
    { tests: { passed: 1, total: 2 } },
    { tests: { passed: 0, total: 0 } },
    { tests: { passed: null, total: null } },
    {},
  ]);
  expect(text(".coverage")).toContain("2/6 test results");
  expect(text(".coverage")).toContain("1/6 all selected tests pass");
  expect(text(".coverage")).toContain("1/6 WasmGC speed (+1 previous)");
  expect(text(".package-groups")).not.toMatch(/null\/null|0\/0|undefined\/undefined/);
  const unknown = root.querySelector<HTMLInputElement>("#es-unknown")!;
  unknown.checked = false;
  unknown.dispatchEvent(new dom.window.Event("change"));
  expect(text(".coverage")).toContain("1/1 test results");
  expect(text(".coverage")).toContain("1/1 WasmGC speed");
});

it("shows a real entry timeout even when the suite passes", () => {
  const { text } = page([
    {
      tests: ok,
      compile: { success: false, timedOut: true },
      validation: { validates: false },
      perf: { lanes: { standaloneDynamic: { status: "result-mismatch" }, standalone: { status: "skipped" } } },
    },
  ]);
  expect(text(".badges")).toContain("compile failed");
  expect(text(".badges")).toContain("not validated");
  expect(text(".rows")).toContain("Time limit reached");
  expect(text(".speed-standalone-dynamic")).toBe("Result mismatch");
  expect(text(".speed-standalone-static")).toBe("Skipped");
});

it("keeps upstream registration counts separate from generated cases", () => {
  const { text } = page([{ tests: { ...ok, executed: 3, upstreamTestsSeen: 1 } }]);
  expect(text(".rows")).toContain("3 executed · upstream count 1");
  expect(text(".rows")).not.toContain("3 of 1");
  const typescript = { ...ok, executed: 731, upstreamTestsSeen: 1761, registrationSites: 1761, unavailableInfra: 1706 };
  expect(page([{ tests: typescript }]).text(".rows")).toContain(
    "731 executed · 1706 of 1761 test definitions not run (their setup is missing)",
  );
});

it("reports the scored subset without claiming unmeasured files or native failures passed", () => {
  const { text } = page([
    { tests: { ...ok, upstreamTestsSeen: 4, filesWithoutResult: 1 } },
    { tests: { ...ok, upstreamTestsSeen: 4, harnessIncompatible: 2 } },
    { tests: { ...ok, upstreamTestsSeen: 2, registrationSites: 2, executed: 3 } },
  ]);
  expect(text(".coverage")).toContain("3/3 test results");
  expect(text(".coverage")).toContain("1/3 all selected tests pass");
  expect(text(".package-groups")).toContain("1 selected file without results");
  expect(text(".package-groups")).toContain("2 native failures excluded");
  expect(text(".package-groups")).toContain("3 executed · 2 test definitions");
});

it("does not count the same native failures twice on older React cards", () => {
  const { text } = page([
    { name: "react", tests: { ...ok, upstreamTestsSeen: 24, unavailableInfra: 21, harnessIncompatible: 21 } },
    { name: "react-dom", tests: { ...ok, upstreamTestsSeen: 401, unavailableInfra: 398, harnessIncompatible: 398 } },
  ]);
  expect(text(".package-groups")).toContain("21 native failures excluded");
  expect(text(".package-groups")).toContain("398 native failures excluded");
  expect(text(".package-groups")).not.toContain("skipped (unavailable infra)");
});

it("shows a scored case without an execution result and names the failed file", () => {
  const { text } = page([
    {
      tests: {
        kind: "upstream-suite",
        passed: 355,
        total: 356,
        executed: 355,
        admitted: 358,
        registrationSites: 3288,
        unavailableInfra: 2930,
        harnessIncompatible: 2,
      },
      correctness: { status: "divergent", reason: "1 of 356 operations diverged from native node" },
      playground: {
        files: [
          {
            path: "packages/test/errorWithStack.test.ts",
            status: "compile_error",
            tests: [{ name: "calls captureStackTrace", status: "failed" }],
          },
        ],
      },
    },
  ]);
  expect(text(".rows")).toContain("358 selected · 356 scored · 355 executed");
  expect(text(".rows")).toContain("1 of 356 scored cases without an execution result");
  expect(text(".rows")).toContain("2930 of 3288 test definitions not run");
  expect(text(".rows")).toContain("2 native failures excluded");
  expect(text(".rows")).toContain("errorWithStack.test.ts · calls captureStackTrace");
  expect(text(".rows")).not.toContain("operations diverged");
});

it("shows selection and missing setup even when a suite has no score", () => {
  const { text } = page([
    {
      tests: {
        kind: "upstream-suite",
        status: "blocked",
        admitted: 6,
        executed: 0,
        registrationSites: 318,
        unavailableInfra: 312,
      },
    },
  ]);
  expect(text(".rows")).toContain("6 selected · 0 executed · 312 of 318 test definitions not run");
  expect(text(".rows")).not.toContain("0/0");
});

it("separates sampled APIs from suites and shows the first failed input without leaking guest stacks", () => {
  const workload = { kind: "api-workload", status: "measured", ...ok };
  const { root, text } = page([
    { tests: workload, correctness: { status: "verified" } },
    {
      tests: {
        ...workload,
        passed: 1,
        cases: [
          { seed: 0, match: true },
          { seed: 1, expected: 1, actual: 0, match: false },
        ],
      },
    },
    {
      tests: {
        ...workload,
        passed: 0,
        cases: [{ seed: 0, expected: 0, error: "TypeError: /private/root/<img src=x>", match: false }],
      },
    },
    {
      tests: {
        kind: "upstream-suite",
        passed: 6,
        total: 6,
        executed: 6,
        admitted: 6,
        registrationSites: 318,
        unavailableInfra: 312,
      },
    },
  ]);
  expect(text(".coverage")).toContain("1/3 all sampled inputs matched");
  expect(text(".coverage")).toContain("1/1 all selected tests pass");
  const cards = root.querySelectorAll(".card");
  expect(cards[0].textContent).toContain("sample inputs matched Node");
  expect(text(".package-groups")).toContain("Input 1 · Node returned 1 · Wasm returned 0");
  expect(text(".package-groups")).toContain("Input 0 · Node returned 0 · Wasm threw (TypeError)");
  expect(text(".package-groups")).not.toContain("/private/root");
  expect(root.querySelector(".card img")).toBeNull();
});

it("labels an old exception without inventing a payload or a comparison", () => {
  const reason = "[object WebAssembly.Exception]";
  const { text } = page([
    { tests: { kind: "api-workload", status: "blocked", reason }, correctness: { status: "unverified", reason } },
  ]);
  expect(text(".rows")).toContain("Guest exception (payload unavailable)");
  expect(text(".rows")).not.toContain(reason);
  expect(text(".coverage")).toContain("0/1 all sampled inputs matched");
});

it("pairs cold Wasm and Node times with the right measured input and freshness", () => {
  const lanes = {
    standaloneDynamic: { ...measured, coldWasmUs: 1500, coldNodeUs: 300 },
    standalone: { ...measured, coldWasmUs: 280, coldNodeUs: 90 },
  };
  const { text } = page([{ perf: { lanes }, refresh: { status: "stale" } }]);
  const dynamic = text(".standalone-dynamic-chart");
  expect(dynamic).toContain("Previous WasmGC · warm");
  expect(dynamic).toContain("Wasm 5 µs · Node 2 µs");
  expect(dynamic).toContain("Previous WasmGC · cold");
  expect(dynamic).toContain("Wasm 1,500 µs · Node 300 µs");
  expect(dynamic).not.toContain("280 µs");
  expect(text(".standalone-precompiled-chart")).toContain("Wasm 280 µs · Node 90 µs");
});

it("omits partial, invalid, failed or mismatched cold comparisons", () => {
  const pair = { ...measured, coldWasmUs: 130, coldNodeUs: 50 };
  const invalid = [
    { ...measured, coldNodeUs: 50 },
    { ...pair, coldNodeUs: 0 },
    { ...pair, coldWasmUs: Infinity },
    { ...pair, coldDiagnostic: "failed <img src=x>" },
    { ...pair, status: "result-mismatch" },
  ];
  const { text } = page(invalid.map((standaloneDynamic) => ({ perf: { lanes: { standaloneDynamic } } })));
  expect(text(".cards")).not.toMatch(/cold|130 µs|50 µs|Infinity/i);
  expect(text(".cards")).toContain("Wasm 5 µs · Node 2 µs");
  expect(text(".cards")).toContain("Result mismatch");
});

it("reports entry timing and bytes without claiming execution or exposing compiler text", () => {
  const sample = "This code throws an error when it is reached: <img src=x>";
  const compile = { success: true, durationMs: 1250, binaryBytes: 2048, categories: { warning: { sample } } };
  const { root, text } = page([{ tests: ok, compile }]);
  expect(text(".group-title")).toContain("Compiles and validates");
  expect(text(".entry-details")).toBe("1,250 ms elapsed · 2,048 bytes · Some code throws if reached");
  expect(text(".rows")).toContain("3/3");
  expect(root.querySelector(".card img")).toBeNull();
});

it("keeps timeout evidence and excludes invalid sizes and unrelated diagnostics", () => {
  const { root, text } = page([
    { compile: { success: true, durationMs: -1, binaryBytes: 0, errorCount: 1 } },
    {
      compile: { success: true, durationMs: NaN, binaryBytes: 1.5, categories: { other: { sample: "implicit any" } } },
    },
    { compile: { success: false, timedOut: true, durationMs: 900000, binaryBytes: 100 } },
  ]);
  expect(root.querySelectorAll(".entry-details")).toHaveLength(1);
  expect(text(".entry-details")).toBe("Time limit reached · 900,000 ms elapsed");
});

it("keeps declaration checks separate from runtime failures and speed coverage", () => {
  const { root, text } = page([
    { tests: { kind: "api-workload", ...ok }, perf: { lanes: { standaloneDynamic: measured } } },
    {
      name: "@types/node",
      shape: "declarations",
      compile: { status: "declarations-only" },
      validation: {},
      tests: { kind: "declaration-check", reason: "TypeScript consumer passed." },
    },
  ]);
  expect(text(".coverage")).toContain("1/1 WasmGC speed");
  expect(text(".package-groups")).toContain("Type declarations");
  expect(text(".package-groups")).toContain("API vs Node");
  const card = root.querySelectorAll(".card")[1];
  expect(card.textContent).toContain("TypeScript consumer passed.");
  expect(card.querySelector(".speed-factor")).toBeNull();
  expect(card.querySelector(".playground-link")).toBeNull();
  expect(card.closest(".package-group")?.textContent).not.toContain("Fail to compile");
});

it("does not turn a missing worker report into a compile failure, even after filtering", () => {
  const { dom, root, text } = page([
    { name: "passed", tests: ok, esEdition: { required: 5 } },
    { name: "failed", compile: { success: false }, validation: { validates: false }, esEdition: { required: 5 } },
    {
      name: "unreported",
      version: null,
      entryFile: null,
      compile: { success: false },
      validation: { validates: false },
      tests: { kind: "upstream-suite", status: "refresh-failed" },
      refresh: { status: "stale" },
      measuredAt: "2026-12-26T14:00:00Z",
    },
  ]);
  const pending = Array.from(root.querySelectorAll(".card")).find((card) => card.textContent?.includes("unreported"))!;
  expect(pending.closest(".package-group")?.querySelector(".group-title")?.textContent).toContain(
    "No measurement report",
  );
  expect(pending.textContent).not.toMatch(/compile failed|upstream suite|vnull|2026-/);
  expect(pending.querySelector("a")?.getAttribute("href")).toBe("https://www.npmjs.com/package/unreported");
  expect(text(".coverage")).toContain("1/2 test results");
  const counts = () => Array.from(root.querySelectorAll(".metric .value"), (item) => item.textContent);
  expect(counts()).toEqual(["3", "1/2", "1/2"]);
  const unknown = root.querySelector<HTMLInputElement>("#es-unknown")!;
  unknown.checked = false;
  unknown.dispatchEvent(new dom.window.Event("change"));
  expect(counts()).toEqual(["2", "1/2", "1/2"]);
  expect(pending.hasAttribute("hidden")).toBe(true);
});
