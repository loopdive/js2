// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8050 — on the Prepared path only the entry's exports leave the program. An `export function` in another source is
// internal linkage (a sibling imports it), so a non-primitive signature there is not refused as a host boundary.
import { describe, expect, it } from "vitest";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";

const SLOW = 240_000;
const PROGRAMS = [
  {
    helper: "function pick(xs, i) { return xs[i]; }\n",
    entry: `import { pick } from "./helper.mjs";\nexport function run(): number { return Number(pick([1, 2, 3], 2)); }\n`,
    names: "pick",
    expected: 3,
  },
  {
    helper: "function wrap(o) { return { inner: o }; }\n",
    entry: `import { wrap } from "./helper.mjs";\nexport function run(): number { return Number(wrap(4).inner); }\n`,
    names: "wrap",
    expected: 4,
  },
];

async function runEntry(helper: string, entry: string): Promise<number> {
  const result = await compileMulti({ "helper.mjs": helper, "entry.ts": entry }, "entry.ts", {
    allowJs: true,
    target: "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(requiredPreparedAbortBodies(result) ?? []).toEqual([]);
  const module = new WebAssembly.Module(result.binary);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  const exports = new WebAssembly.Instance(module, {}).exports as Record<string, () => number>;
  exports.__module_init?.();
  return exports.run!();
}

describe("#8050 — a non-entry `export function` is internal linkage on the Prepared path", () => {
  it(
    "compiles and runs a helper's non-primitive `export function`, as its export-list form does",
    async () => {
      for (const { helper, entry, names, expected } of PROGRAMS) {
        expect(await runEntry(`export ${helper}`, entry)).toBe(expected);
        expect(await runEntry(`${helper}export { ${names} };\n`, entry)).toBe(expected);
      }
    },
    SLOW,
  );
});
