// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// @vitest-environment jsdom
// (#11078) The bars of the benchmarks as runtimes: startup, init, cold and warm, which add up to the whole time.
import { JSDOM } from "jsdom";
import { expect, it, vi } from "vitest";

vi.stubGlobal("localStorage", new JSDOM("", { url: "https://js2.test/" }).window.localStorage);
const { chartsOf } = await import("../website/components/benchmark-chart.js" as string);
const { duration } = await import("../website/components/benchmark-runtime-bar.js" as string);
const { comparable, medians, SERIES, stepsOf, totalOf } = await import(
  "../website/components/benchmark-speed-data.js" as string
);

const steps = { startup: 10, init: 20, cold: 30 };
const program = { name: "Richards", target: "linear", wasmUs: 2, jsUs: 1, coldWasmUs: 6, coldJsUs: 3 };
const measured = { firstRuns: 10, coldWasmSteps: steps, coldJsSteps: { startup: 5, init: 5, cold: 20 } };
const rowsOf = (...programs: object[]) => SERIES.octane.rows({ programs });
const draw = (rows: any[], lane = rows[0]): HTMLElement => chartsOf(rows, { bars: "runtime" }).speed.barsOf(rows)(lane);
/** The parts or the lines of a bar, each with a position as a share of V8's or the program's 80 µs. */
const shares = (bar: HTMLElement, which: "fill" | "mark", side: "width" | "left") =>
  [...bar.querySelectorAll<HTMLElement>(`.track > .${which}`)].map(({ className, style }) => [
    className.split(" ").at(-1),
    Math.round(Number.parseFloat(style[side]) * 1.04),
  ]);

it("draws the four steps one after another, and V8's first run and total as lines on the same scale", () => {
  const bar = draw(rowsOf({ ...program, ...measured }));
  // Ten runs each: 60 and 20 microseconds of the program, 30 and 10 of V8.
  expect(shares(bar, "fill", "width")).toEqual([
    ["startup", 13],
    ["init", 25],
    ["cold", 38],
    ["warm", 25],
  ]);
  expect(shares(bar, "mark", "left")).toEqual([
    ["cold", 38],
    ["warm", 50],
  ]);
  expect([...bar.querySelectorAll(".value")].map(({ textContent }) => textContent)).toEqual(["80 µs", "40 µs"]);
  expect(bar.title).toBe(
    "Total 80 µs: startup 10 µs, init 20 µs, cold 30 µs, warm 20 µs; " +
      "V8 40 µs: startup 5.0 µs, init 5.0 µs, cold 20 µs, warm 10 µs",
  );
});

it("says so where the first run was not measured in steps, or not at all", () => {
  const unsplit = rowsOf(program);
  expect(shares(draw(unsplit), "fill", "width").map(([step]) => step)).toEqual(["first", "warm"]);
  expect(chartsOf(unsplit, { bars: "runtime" }).speed.heading().textContent).toContain("steps not split");
  const [warmOnly] = rowsOf({ ...program, coldWasmUs: undefined });
  expect(stepsOf(warmOnly.times.own)).toBeNull();
  expect(draw([warmOnly]).querySelector(".value")!.textContent).toBe("–");
  expect(draw([warmOnly]).title).toMatch(/^Total not measured, only warm 2.0 µs; V8 /);
});

it("gives the median program as shares of V8's whole time", () => {
  const slower = { ...program, ...measured, name: "Crypto", wasmUs: 40 };
  const quicker = { ...program, ...measured, name: "Splay", wasmUs: 0.5 };
  const [{ times }] = medians(rowsOf(slower, { ...program, ...measured }, quicker));
  expect(totalOf(times.own)).toBeCloseTo(2);
  expect(totalOf(times.baseline)).toBeCloseTo(1);
  // A program without a first run in one build is in the median of none.
  const native = { ...program, target: "native" };
  const [both, noFirstRun] = [rowsOf(program, native), rowsOf(program, { ...native, coldWasmUs: undefined })];
  expect(comparable([both, noFirstRun], "runtime")).toEqual(both);
  expect(comparable([both, noFirstRun])).toHaveLength(4);
});

it("keeps speeds where the two runs are no steps of one", () => {
  const rows = rowsOf(program);
  expect(chartsOf(rows, { bars: "runtime", states: ["off", "on"] }).speed.title).toBe("Speed");
  expect(chartsOf(rows, { bars: "runtime" }).speed.title).toBe("Runtime");
});

it("writes every time in at most seven characters", () => {
  const texts = [0.04, 9.96, 999.6, 1040, 99_600, 999_700, 12e6].map(duration);
  expect(texts).toEqual(["<0.1 µs", "10 µs", "1.0 ms", "1.0 ms", "100 ms", "1.0 s", "12 s"]);
});

it("is chosen in the menu for every page", async () => {
  await import("../website/components/site-nav.js" as string);
  const nav = document.createElement("site-nav");
  document.body.replaceChildren(nav);
  const select = nav.shadowRoot!.querySelector<HTMLSelectElement>(".bars select")!;
  await vi.waitFor(() => expect([...select.options].map(({ value }) => value)).toEqual(["speed", "runtime"]));
  select.value = "runtime";
  select.dispatchEvent(new Event("change"));
  expect(location.search).toBe("?bars=runtime");
  expect(localStorage.getItem("js2-bars")).toBe("runtime");
});
