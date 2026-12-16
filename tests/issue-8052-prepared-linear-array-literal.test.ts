// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8052 — an array literal on the Prepared path is the realm's array (#7579), which only the native dynamic lane
// (WasmGC standalone) has. On linear the compile threw `runtime callable …__ir_array_literal has no canonical
// declaration`; the unit now refuses by name, and standalone still builds the array.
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
const ENTRY = `import { run as body } from "./bench.mjs";\nexport function run(): number { return Number(body()); }\n`;

const compileOn = (target: "standalone" | "linear") =>
  compileMulti({ "bench.mjs": PUSH_POP, "entry.ts": ENTRY }, "entry.ts", {
    allowJs: true,
    target,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });

describe("#8052 Prepared array literal per lane", () => {
  it("linear refuses the unit by name instead of throwing", async () => {
    const result = await compileOn("linear");
    expect(requiredPreparedAbortBodies(result)).toEqual([
      expect.objectContaining({
        name: "run",
        code: "array-representation-unsupported",
        detail: expect.stringContaining("array literal on a lane without the realm's array"),
      }),
    ]);
  });

  it("standalone builds the realm array and agrees with JS", async () => {
    const result = await compileOn("standalone");
    expect(result.success).toBe(true);
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const { instance } = await WebAssembly.instantiate(result.binary, {});
    expect((instance.exports.run as () => number)()).toBe(10);
  });
});
