// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8052 / #8067 — a literal on the Prepared path is the realm's (#7579, #7354 O1). Since #8427 linear memory has the
// same realm, so both backends build an array literal, an empty array and an object literal and agree with JS.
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
    ["empty array", PUSH_POP, 10],
    ["array literal", ARRAY, 2],
    ["object literal", OBJECT, 3],
  ])("both backends build an %s in the realm and agree with JS", async (_, source, expected) => {
    for (const target of ["standalone", "linear"] as const) {
      const result = await compileOn(target, source);
      expect(result.success).toBe(true);
      expect(requiredPreparedAbortBodies(result)).toEqual([]);
      const { instance } = await WebAssembly.instantiate(result.binary, {});
      expect((instance.exports.run as () => number)(), target).toBe(expected);
    }
  });
});
