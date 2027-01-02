// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// @vitest-environment jsdom
// (#11082) The sizes beside the speeds: the program, extended by the engine that it needs to run.
import { JSDOM } from "jsdom";
import { afterEach, expect, it, vi } from "vitest";

vi.stubGlobal("localStorage", new JSDOM("", { url: "https://js2.test/" }).window.localStorage);
const { engineNote, sizeChart } = await import("../website/components/benchmark-size-bar.js" as string);
const { sizeButtons, whenChosen } = await import("../website/components/benchmark-engine.js" as string);
const { speedTable } = await import("../website/components/benchmark-rows.js" as string);
const { engineOf, inBytes, medians, SERIES } = await import("../website/components/benchmark-speed-data.js" as string);

const engines = { v8: { tool: "Node.js 25", bytes: 100e6 }, wasmtime: { tool: "Wasmtime 46", bytes: 50e6 } };
const row = { name: "Richards", wasmUs: 2, jsUs: 1, wasmBytes: 20e6, jsBytes: 1000 };
const rowsOf = (...programs: object[]) => SERIES.octane.rows({ programs });
const [wasm, native] = rowsOf({ ...row, target: "linear" }, { ...row, target: "native" });
const draw = (lane: object, options: object): HTMLElement => {
  const lanes = [wasm, native];
  return sizeChart(lanes, options).barsOf(lanes)(lane);
};
const parts = (bar: HTMLElement) =>
  [...bar.querySelectorAll<HTMLElement>(".fill")].map(({ className }) => className.split(" ").at(-1));
/** Where V8's line stands, in percent of the track. */
const lineOf = (bar: HTMLElement) => Math.round(Number.parseFloat(bar.querySelector<HTMLElement>(".mark")!.style.left));
const textsOf = (bar: HTMLElement, which: string) =>
  [...bar.querySelectorAll(which)].map(({ textContent }) => textContent);
const figuresOf = (bar: HTMLElement) => textsOf(bar, ".value");

afterEach(() => document.body.replaceChildren());

it("extends a program by the engine that runs it, and a native one by none", () => {
  expect(parts(draw(wasm, { engines }))).toEqual(["code", "engine"]);
  expect(draw(wasm, { engines }).title).toBe(
    "Size 120 MB: program 20 MB, engine 100 MB; V8 100 MB: program 1.0 kB, engine 100 MB",
  );
  expect(parts(draw(native, { engines }))).toEqual(["code"]);
  expect(figuresOf(draw(wasm, { engines }))).toEqual(["20 MB", "120 MB"]);
  expect(figuresOf(draw(native, { engines }))).toEqual(["20 MB"]);
  expect(textsOf(draw(wasm, { engines }), ".caption")).toEqual(["program", "with V8", "V8 100 MB"]);
  expect(textsOf(draw(native, { engines }), ".caption")).toEqual(["program", "", "V8 100 MB"]);
  expect(lineOf(draw(wasm, { engines }))).toBe(80);
  expect(sizeChart([native], { engines }).heading().textContent).not.toContain("engine");
  expect(engineNote([wasm], engines)[0].textContent).toContain("Node.js 25, 100 MB; Wasmtime 46, 50 MB");
});

it("shows the programs alone without the engines", () => {
  expect(parts(draw(wasm, {}))).toEqual(["code"]);
  expect(lineOf(draw(wasm, {}))).toBe(0);
  expect(draw(wasm, {}).title).toBe("Size 20 MB: program 20 MB; V8 1.0 kB: program 1.0 kB");
  expect(sizeChart([wasm], {}).heading().textContent).not.toContain("engine");
  expect(engineNote([wasm], {})).toEqual([]);
});

it("knows the engine of a build by the place it runs in, also in a median", () => {
  const places = ["WasmGC", "Linear memory, Node.js", "WasmGC, Wasmtime, trained on sample runs", "Native"];
  expect(places.map((build) => engineOf({ build }))).toEqual(["v8", "v8", "wasmtime", null]);
  const scenarios = ["cold", "warm"].map((scenario) => ({
    name: "fib",
    scenario,
    ...{ wasmUs: 1, jsUs: 1, linearUs: 1, wasmBytes: 100, linearBytes: 900, jsBytes: 1700 },
  }));
  const [median] = medians(SERIES.wasmtime.rows(scenarios));
  expect(engineOf(median)).toBe("wasmtime");
  expect(median.bytes).toEqual({ own: 100, baseline: 1700 });
});

it("has a column only where a size is known", () => {
  const titles = (lanes: object[]) =>
    [
      ...speedTable({ programs: [{ name: "Richards", lanes }] }, { columns: ["speed", "size"] }).querySelectorAll(
        ".title",
      ),
    ]
      .map(({ textContent }) => textContent)
      .filter(Boolean);
  expect(titles([wasm])).toEqual(["Speed", "Size"]);
  expect(titles(rowsOf({ ...row, target: "linear", wasmBytes: undefined }))).toEqual(["Speed"]);
});

it("writes every size in at most seven characters", () => {
  expect([100, 999, 999.9, 1000, 99_960, 999_600, 123_571_152].map(inBytes)).toEqual([
    ...["100 B", "999 B", "1.0 kB", "1.0 kB", "100 kB", "1.0 MB", "124 MB"],
  ]);
});

it("counts the engine unless the visitor leaves it out, and keeps that for every page", async () => {
  const manifest = { engineBytes: { v8: 100e6 }, toolVersions: { node: "v25.7.0" } };
  vi.stubGlobal("fetch", async () => ({ ok: true, json: async () => manifest }));
  const show = vi.fn();
  await whenChosen(show);
  expect(show).toHaveBeenLastCalledWith(
    expect.objectContaining({ engines: { v8: { tool: "Node.js 25.7.0", bytes: 100e6 } } }),
  );
  const buttons = sizeButtons() as HTMLElement;
  [...buttons.querySelectorAll("button")].find(({ textContent }) => textContent === "Program only")!.click();
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ engines: {} }));
  expect(localStorage.getItem("js2-size")).toBe("program");
  expect(location.search).toBe("?size=program");
});
