// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The state of the realm, the global that says how far its start has come, for `realm-state.ts`. */
import { BUILTIN_REALM_INITIALIZED as ready } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PackedCode } from "../../../wasm/physical/packed-code.js";

export interface Realm {
  readonly state: number;
  readonly initialize: number;
}
export const literal = (op: NeutralInstr | undefined, value: number) => op?.op === "i32.const" && op.value === value;
const reads = (op: NeutralInstr | undefined, state: number) => op?.op === "global.get" && op.index === state;
const writes = (op: NeutralInstr | undefined, state: number) => op?.op === "global.set" && op.index === state;

// The cache invalidations inserted between a publication constant and
// global.set must be straight-line, stack neutral and cannot call out.
function clears(ops: NeutralInstr[], state: number): boolean {
  let height = 0;
  for (const op of ops) {
    switch (op.op) {
      case "global.get":
      case "object.null":
      case "i32.const":
        height++;
        break;
      case "global.set":
        if (op.index === state) return false;
        height--;
        break;
      case "i32.add":
        if (height < 2) return false;
        height--;
        break;
      case "sequence.fill":
        height -= 4;
        break;
      case "if":
        if (op.blockType.kind !== "empty" || op.else?.length || !clears(op.then, state)) return false;
        height--;
        break;
      default:
        return false;
    }
    if (height < 0) return false;
  }
  return !height;
}

// Recognize the native try_table publication protocol in the final bodies.
// The only way into bootstrap is from zero. Reentry sees 1 and returns
// before any effect. After publishing 2 no throwing instruction can reach
// the failure handler. A failed initialization throws again on every retry.
export function protocol(body: NeutralInstr[], state: number) {
  const [before, minus, eq, failed, again, live, one] = body;
  const join = body.at(-1);
  if (
    !reads(before, state) ||
    !literal(minus, -1) ||
    eq?.op !== "i32.eq" ||
    failed?.op !== "if" ||
    failed.else?.length ||
    failed.then.at(-1)?.op !== "throw" ||
    !failed.then
      .slice(0, -1)
      .every(
        (op) => op.op === "global.get" || op.op === "i32.const" || op.op === "call" || op.op === "value.from_object",
      ) ||
    !reads(again, state) ||
    live?.op !== "if" ||
    live.then.length !== 1 ||
    live.then[0]?.op !== "return" ||
    live.else?.length ||
    !literal(one, 1) ||
    !writes(body.at(-2), state) ||
    !clears(body.slice(7, -2), state) ||
    join?.op !== "block"
  )
    return false;
  const handler = join.body[0];
  const exit = join.body.at(-1);
  if (
    handler?.op !== "block" ||
    handler.body.length !== 2 ||
    !literal(join.body[1], -1) ||
    !clears(join.body.slice(2, -3), state) ||
    !writes(join.body.at(-3), state) ||
    join.body.at(-2)?.op !== "throw" ||
    exit?.op !== "br" ||
    exit.depth !== 0
  )
    return false;
  const [region, skip] = handler.body;
  if (region?.op !== "try_table" || skip?.op !== "br" || skip.depth !== 1 || !writes(region.body.at(-1), state))
    return false;
  const seed = region.body.slice(0, -1);
  let publish = seed.length - 1;
  while (publish >= 0 && !literal(seed[publish], ready)) publish--;
  if (publish < 0 || !clears(seed.slice(publish + 1), state)) return false;
  let privateState = true;
  walkInstructionDag(seed, (op) => {
    if (writes(op, state)) privateState = false;
  });
  return privateState;
}

/** How the three rows from `row` on compare the state of the realm with its last one, if they do. */
export function testsReady(code: PackedCode, row: number, end: number, state: number): "i32.eq" | "i32.ne" | undefined {
  if (row + 2 >= end || code.name(row) !== "global.get" || code.word(row, 0) !== state) return undefined;
  if (code.name(row + 1) !== "i32.const" || code.word(row + 1, 0) !== ready) return undefined;
  const compared = code.name(row + 2);
  return compared === "i32.eq" || compared === "i32.ne" ? compared : undefined;
}
