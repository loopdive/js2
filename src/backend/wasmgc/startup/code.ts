// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9059) What the loader is written in, besides the instruction builders of `wasm/model`.

import { get, i32, op, tee } from "../../../wasm/model/instruction-builders.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";

export const OBJECT: ValType = { kind: "eqref" };

export const getGlobal = (index: number): Instr => ({ op: "global.get", index });
export const setGlobal = (index: number): Instr => ({ op: "global.set", index });

/** Runs `body` again while the number that it leaves is not zero. */
export const loop = (body: Instr[]): Instr => ({
  op: "loop",
  blockType: { kind: "empty" },
  body: [...body, { op: "br_if", depth: 0 }],
});
/** Runs `body` as often as the local `count` says, at least once. */
export const repeat = (count: number, body: readonly Instr[]): Instr =>
  loop([...body, get(count), i32(1), op("i32.sub"), tee(count)]);
