// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8052 — a literal on the Prepared path is the realm's (#7579, #7354 O1), which only the native dynamic lane (WasmGC
// standalone) has. On linear the compile threw `runtime callable …__ir_array_literal has no canonical declaration`.
// (#8067) The resolver gives the literal to the realm only on that lane: on linear an array literal, an object literal
// and an empty array keep their typed lowering, which builds them or refuses the unit by its own named gap, and
// standalone still builds the realm array.
import { describe, expect, it } from "vitest";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";

const PUSH_POP = `
export function run() {
  const arr = [];
  for (let i = 0; i < 10; i = i + 1) arr.push(i);
  let count = 0;
  while (arr.length > 0) { arr.pop(); count = count + 1; }
  return count;
}
`;
const ARRAY = `export function run() { const a = ["x", "y"]; return a.length; }`;
const OBJECT = `export function run() { const o = { x: 1, y: 2 }; return o.x + o.y; }`;
const ENTRY = `import { run as body } from "./bench.mjs";\nexport function run(): number { return Number(body()); }\n`;

const compileOn = (target: "standalone" | "linear", source: string) =>
  compileMulti({ "bench.mjs": source, "entry.ts": ENTRY }, "entry.ts", {
    allowJs: true,
    target,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });

describe("#8052 / #8067 Prepared literals per lane", () => {
  it.each([
    ["empty array", PUSH_POP, "body-shape-rejected", "empty array 'arr' escapes before its element type is closed"],
    ["array literal", ARRAY, "array-representation-unsupported", "array literal element type string"],
    ["object literal", OBJECT, "property-access-unsupported", "ordinary read .x of a receiver off its source carrier"],
  ])("linear keeps the typed lowering of an %s, which refuses by its own gap", async (_, source, code, detail) => {
    const result = await compileOn("linear", source);
    expect(result.success).toBe(true);
    const rows = requiredPreparedAbortBodies(result) ?? [];
    expect(rows).toEqual([expect.objectContaining({ name: "run", code, detail: expect.stringContaining(detail) })]);
    expect(rows[0]!.detail).not.toContain("realm");
  });

  it("standalone builds the realm array and agrees with JS", async () => {
    const result = await compileOn("standalone", PUSH_POP);
    expect(result.success).toBe(true);
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.run as () => number)()).toBe(10);
  });
});
