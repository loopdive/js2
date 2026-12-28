// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { localGet as get, i32Const } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { SMALL_INTEGER, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import type { NativeNumberSlots } from "./number-projection.js";
import { RECORD_WIDTH } from "./compact-record-storage.js";

type Key = Extract<NeutralInstr, { op: "global.get" }>;
type Match = ReturnType<typeof directCallMatcher>;

interface Read {
  key: Key;
  // Replay caller-visible local assignments only after the whole group passed.
  before: NeutralInstr[];
  save: NeutralInstr;
  project?: NeutralInstr[];
}

function fromLocal(op: NeutralInstr | undefined, index: number) {
  return op?.op === "local.get" && op.index === index;
}

// A value carried through a join can have three locals: the JS reference,
// a number flag and the f64 payload. Only the two registered pure intrinsics
// are removable. Never speculate about ToNumber or an arbitrary branch.
function numberProjection(ops: NeutralInstr[], i: number, raw: number, match: Match, numbers: NativeNumberSlots) {
  const predicate = ops[i + 2],
    flag = ops[i + 4],
    branch = ops[i + 6],
    payload = ops[i + 7];
  if (!fromLocal(ops[i], raw) || !match(ops[i + 1], numbers.isNumber) || predicate?.op !== "local.set") return;
  // Some joins carry the payload on the stack at the end of the edge.
  // Leave that later use alone and replace just the predicate here.
  const hit: NeutralInstr[] = [i32Const(1), predicate];
  if (
    !fromLocal(ops[i + 3], predicate.index) ||
    flag?.op !== "local.set" ||
    !fromLocal(ops[i + 5], predicate.index) ||
    branch?.op !== "if" ||
    branch.blockType.kind !== "val" ||
    branch.blockType.type.kind !== "f64" ||
    branch.then.length !== 2 ||
    !fromLocal(branch.then[0], raw) ||
    !match(branch.then[1], numbers.unboxNumber) ||
    branch.else?.length !== 1 ||
    branch.else[0]?.op !== "f64.const" ||
    payload?.op !== "local.set"
  )
    return { end: i + 3, hit };
  hit.push(
    get(predicate.index),
    flag,
    get(raw),
    { op: "object.as", type: SMALL_INTEGER },
    { op: "integer.unbox" },
    { op: "f64.convert_i32_s" },
    payload,
  );
  return { end: i + 8, hit };
}

export function readGroup(
  ops: NeutralInstr[],
  start: number,
  receiver: number,
  fused: number,
  layouts: readonly number[][],
  match: Match,
  numbers?: NativeNumberSlots,
) {
  const reads: Read[] = [];
  let end = start;
  while (reads.length < RECORD_WIDTH) {
    // Follow straight-line copies between reads. No intervening assignment
    // may replace the receiver used for the common layout guard.
    let i = end,
      base = receiver;
    while (ops[i]?.op === "local.get") {
      const copy = ops[i + 1];
      if (copy?.op !== "local.set" || copy.index === receiver) break;
      base = fromLocal(ops[i], receiver) ? copy.index : receiver;
      i += 2;
    }
    const key = ops[i + 1],
      call = ops[i + 3],
      save = ops[i + 4];
    if (
      (!fromLocal(ops[i], receiver) && !fromLocal(ops[i], base)) ||
      key?.op !== "global.get" ||
      ops[i + 2]?.op !== "i32.const" ||
      call?.op !== "call" ||
      call.funcIdx !== fused ||
      save?.op !== "local.set"
    )
      break;
    const project = numbers && numberProjection(ops, i + 5, save.index, match, numbers);
    reads.push({ key, save, before: ops.slice(end, i), project: project?.hit });
    end = project?.end ?? i + 5;
    if (save.index === receiver) break;
  }
  if (reads.length < 2) return;
  const layout = layouts.find((keys) => reads.every(({ key }) => keys.includes(key.index)));
  if (layout) return { end, fields: reads.map((read) => ({ ...read, position: layout.indexOf(read.key.index) })) };
}
