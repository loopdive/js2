// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9414) A setup of the runtime that ran while compiling leaves no code in the module, unless something can still
 * change what it asks first.
 */
import { describe, expect, it } from "vitest";
import type { Instr } from "../src/wasm/model/instructions.js";
import type { WasmExport } from "../src/wasm/model/module-records.js";
import { withoutFinishedSetups } from "../src/wasm/physical/finished-setups.js";
import type { PhysicalModuleStorage } from "../src/wasm/physical/module-reservations.js";
import { packModule, unpackModule } from "../src/wasm/physical/packed-code.js";

const DONE = 2;

/** `if (progress === DONE) return; progress = DONE;`, which is what a setup begins with. */
const setup = (progress: number, ...more: Instr[]): Instr[] => [
  { op: "global.get", index: progress },
  { op: "i32.const", value: DONE },
  { op: "i32.eq" },
  { op: "if", blockType: { kind: "empty" }, then: [{ op: "return" }] },
  { op: "i32.const", value: DONE },
  { op: "global.set", index: progress },
  ...more,
];
const store = (global: number): Instr[] => [
  { op: "i32.const", value: 0 },
  { op: "global.set", index: global },
];

/** Which of the functions with these bodies keep their code, once the globals have these values. */
function kept(bodies: readonly Instr[][], values: readonly unknown[], exports: WasmExport[] = []): boolean[] {
  const functions = bodies.map((body, index) => ({
    name: `f${index}`,
    typeIdx: 0,
    locals: [],
    body,
    exported: false,
  }));
  const module = { functions, exports } as unknown as PhysicalModuleStorage;
  const left = withoutFinishedSetups(packModule(module, false), (global) => values[global]);
  return unpackModule(left).functions.map(({ body }) => body.length > 0);
}

describe("the code of a setup", () => {
  it("goes when the setup is done", () => {
    expect(kept([setup(0), [{ op: "call", funcIdx: 0 }]], [DONE])).toEqual([false, true]);
  });
  it("stays when the setup is not done", () => {
    expect(kept([setup(0), setup(1)], [0, 1])).toEqual([true, true]);
  });
  it("stays when other code can store in the global", () => {
    expect(kept([setup(0), store(0)], [DONE])).toEqual([true, true]);
  });
  it("stays when the host can store in the global", () => {
    expect(kept([setup(0)], [DONE], [{ name: "progress", desc: { kind: "global", index: 0 } }])).toEqual([true]);
  });
  it("stays when a setup that stays can store in the global", () => {
    expect(kept([setup(0), setup(1, ...store(0)), setup(2, ...store(1)), store(2)], [DONE, DONE, DONE])).toEqual([
      true,
      true,
      true,
      true,
    ]);
  });
  it("goes when only setups that are done store in the global", () => {
    expect(kept([setup(0), setup(1, ...store(0))], [DONE, DONE])).toEqual([false, false]);
  });
  it("stays when it does something before it returns, or asks for no number", () => {
    const first: Instr[] = [{ op: "call", funcIdx: 1 }, ...setup(0)];
    expect(kept([first, setup(1)], [DONE, null])).toEqual([true, true]);
  });
  it("stays when the function gives a result", () => {
    const answer: Instr[] = [{ op: "global.get", index: 0 }, { op: "return" }];
    expect(kept([answer], [DONE])).toEqual([true]);
  });
});
