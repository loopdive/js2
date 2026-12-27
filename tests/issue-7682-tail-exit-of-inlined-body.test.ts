// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7682, #8731) An inlined method leaves its region by a branch. Where the region stands before a strict function's
// return, a call before that branch is still in tail position: two functions that call each other so may not keep a
// frame per round once the profile inlined one into the other.
import { describe, expect, it } from "vitest";
import { replaceTailFrames } from "../src/backend/wasmgc/program/tail-frames.js";
import type { ValType } from "../src/ir/types.js";
import type { NeutralInstr } from "../src/wasm/model/neutral-instructions.js";
import { packModule, unpackModule } from "../src/wasm/physical/packed-code.js";
import { emitGc, neutralModule, type NeutralModule } from "./helpers/neutral-programs.js";

const i32: ValType = { kind: "i32" };
const n: NeutralInstr = { op: "local.get", index: 0 };
const less: NeutralInstr[] = [n, { op: "i32.const", value: 1 }, { op: "i32.sub" }];
const DEPTH = 1_000_000;

/** `run(n)` counts down to 0 by calling itself out of `region`, which stands before its proper return. */
function countdown(region: NeutralInstr): NeutralModule {
  const module = neutralModule();
  module.types.push({ kind: "func", params: [i32], results: [i32] });
  const body: NeutralInstr[] = [region, { op: "return", properTail: true }];
  module.functions.push({ name: "run", typeIdx: 0, locals: [], body, exported: true });
  module.exports.push({ name: "run", desc: { kind: "func", index: 0 } });
  return unpackModule<NeutralModule>(replaceTailFrames(packModule(module, false, "neutral")));
}
const run = async (module: NeutralModule, argument: number): Promise<unknown> => {
  const { instance } = await WebAssembly.instantiate(emitGc(module) as BufferSource);
  return (instance.exports.run as (n: number) => number)(argument);
};
const result = { kind: "val", type: i32 } as const;
const recurse = (depth: number): NeutralInstr[] => [...less, { op: "call", funcIdx: 0 }, { op: "br", depth }];
const ifZero = (exit: number): NeutralInstr => ({
  op: "if",
  blockType: { kind: "empty" },
  then: [
    { op: "i32.const", value: 7 },
    { op: "br", depth: exit },
  ],
  else: [],
});

describe("#7682 a branch out of an inlined body before a proper return", () => {
  it.each<[string, NeutralInstr]>([
    [
      "from the region itself",
      { op: "block", blockType: result, body: [n, { op: "i32.eqz" }, ifZero(1), ...recurse(0)] },
    ],
    [
      "from a block inside the region",
      {
        op: "block",
        blockType: result,
        body: [
          { op: "block", blockType: { kind: "empty" }, body: [n, { op: "i32.eqz" }, ifZero(2), ...recurse(1)] },
          { op: "unreachable" },
        ],
      },
    ],
  ])("gives up the frame %s", async (_name, region) => {
    expect(await run(countdown(region), DEPTH)).toBe(7);
  });

  it("keeps the call before a branch to a label something else follows", async () => {
    const module = countdown({
      op: "block",
      blockType: result,
      body: [
        { op: "block", blockType: result, body: [n, { op: "i32.eqz" }, ifZero(1), ...recurse(0)] },
        { op: "i32.const", value: 1 },
        { op: "i32.add" },
      ],
    });
    // Every one of the six rounds adds its 1 after the call.
    expect(await run(module, 5)).toBe(7 + 6);
  });
});
