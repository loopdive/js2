// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9782) The types of a program's modules and the layouts of its objects come from one run of the object flow.
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as knownTypes from "../src/ir/analysis/object-flow/known-types.js";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { laneOptions } from "./helpers/backend-parity.js";

vi.mock("../src/ir/analysis/object-flow/known-types.js", async (original) => {
  const module = await original<typeof knownTypes>();
  return {
    ...module,
    knownTypesWhile: vi.fn(module.knownTypesWhile),
    knownTypesInTime: vi.fn(module.knownTypesInTime),
  };
});
beforeEach(() => void vi.clearAllMocks());

const POINTS = `
  export function Point(x, y) { this.x = x; this.y = y; }
  Point.prototype.sum = function () { return this.x + this.y; };
  export function total(n) { let all = 0; for (let i = 0; i < n; i++) all += new Point(i, 1).sum(); return all; }`;

/** A second module with objects: the proof of parameter types, which takes one such module alone, needs no flow then. */
const SEEN = `export const seen = { count: 0 }; export function see(n) { seen.count += n; return seen.count; }`;

const build = async (files: Record<string, string>, entry: string, backend: "wasmgc" | "linear") => {
  const result = await compileMulti(files, entry, {
    ...laneOptions(backend),
    allowJs: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  expect(result.errors).toEqual([]);
  const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
  (exports.__module_init as (() => void) | undefined)?.();
  return { exports, run: exports.run as () => number };
};

describe.each(["wasmgc", "linear"] as const)("#9782 on %s", (backend) => {
  it("one flow answers for the modules and the layouts", async () => {
    const entry = `import { total } from "./points.js"; import { see } from "./seen.js";
      export function run(): number { return see(total(4)); }`;
    const { run } = await build({ "points.js": POINTS, "seen.js": SEEN, "main.ts": entry }, "main.ts", backend);
    expect(run()).toBe(10);
    expect(knownTypes.knownTypesWhile).toHaveBeenCalledTimes(1);
    expect(knownTypes.knownTypesInTime).not.toHaveBeenCalled();
  });

  it("an exported variable of a JavaScript entry stays a number", async () => {
    const entry = `import { total } from "./points.js"; export let made = total(4) > 9 ? 1 : 0;
      export function run() { return made; }`;
    const { run, exports } = await build({ "points.js": POINTS, "main.js": entry }, "main.js", backend);
    expect(run()).toBe(1);
    expect(knownTypes.knownTypesInTime).toHaveBeenCalledTimes(1);
    expect((exports.made as WebAssembly.Global).value).toBe(1);
  });

  it.each([
    ["a namespace", `import * as lib from "./lib.js"; export function run(): number { return lib.step(); }`],
    [
      "a re-export",
      `import { step } from "./lib.js"; export { n } from "./lib.js"; export function run(): number { return step(); }`,
    ],
  ])("a variable that %s hands out keeps its type", async (_name, entry) => {
    const lib = "export let n = 0; export const by = 7; export function step() { n = n + by; return n; }";
    const files = { "points.js": POINTS, "seen.js": SEEN, "lib.js": lib };
    const others = `import { total } from "./points.js"; import { see } from "./seen.js"; see(total(4)); `;
    const { run } = await build({ ...files, "main.ts": others + entry }, "main.ts", backend);
    expect([run(), run()]).toEqual([7, 14]);
    // Only the flow over its file alone knows that nobody else writes it.
    expect(vi.mocked(knownTypes.knownTypesInTime).mock.calls.map(([{ fileName }]) => fileName)).toEqual([
      expect.stringContaining("lib.js"),
    ]);
  });
});
