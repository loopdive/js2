// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10582) Prove that a private Object.keys array is used only for one numeric reduction. */
import { IR_DYN_ADD_FN } from "../../shared/contracts/dynamic-operator-helpers.js";
import { isRuntimeCall } from "./dynamic-realm-calls.js";
import { scanHead } from "./unit-scan.js";
import type { IrFunction, IrInstr, IrValueId } from "../core/nodes.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { objectStaticHelper } from "./dynamic-object-statics.js";

export function initializedAtZero(zero: IrInstr, write: IrInstr, box?: IrInstr) {
  if (
    zero.kind === "const" &&
    zero.value.kind === "f64" &&
    Object.is(zero.value.value, 0) &&
    write.kind === "slot.write" &&
    (box
      ? box.kind === "box" &&
        box.toType.kind === "dynamic" &&
        box.toType.tag === JS_TAG_IDS.NumberF64 &&
        box.value === zero.result &&
        write.value === box.result
      : write.value === zero.result)
  )
    return write.slotIndex;
}

function accumulates(body: readonly IrInstr[], slot: number, left: IrValueId, right: IrValueId, boxed: boolean) {
  const store = body.at(-1);
  if (store?.kind !== "slot.write" || store.slotIndex !== slot) return false;
  const [number, add, box] = body.slice(5);
  if (boxed)
    return (
      body.length === 7 &&
      isRuntimeCall(number, IR_DYN_ADD_FN) &&
      number.args.length === 2 &&
      number.args[0] === left &&
      number.args[1] === right &&
      store.value === number.result
    );
  return (
    body.length === 9 &&
    number?.kind === "dyn.to_number" &&
    number.value === right &&
    add?.kind === "binary" &&
    add.op === "f64.add" &&
    add.lhs === left &&
    add.rhs === number.result &&
    box?.kind === "box" &&
    box.value === add.result &&
    store.value === add.result
  );
}

/** All reads use the same cursor, list, receiver and accumulator. */
function addsField(
  body: readonly IrInstr[],
  owner: IrValueId,
  keys: IrValueId,
  cursor: number,
  sum: number,
  boxed: boolean,
) {
  const [read, i, index, key, field] = body;
  return (
    read?.kind === "slot.read" &&
    read.slotIndex === sum &&
    i?.kind === "slot.read" &&
    i.slotIndex === cursor &&
    index?.kind === "box" &&
    index.value === i.result &&
    index.toType.kind === "dynamic" &&
    index.toType.tag === JS_TAG_IDS.NumberF64 &&
    key?.kind === "dyn.member_get" &&
    key.recv === keys &&
    key.key === index.result &&
    field?.kind === "dyn.member_get" &&
    field.recv === owner &&
    field.key === key.result &&
    read.result !== null &&
    field.result !== null &&
    accumulates(body, sum, read.result, field.result, boxed)
  );
}

export function enumerableSum(fn: IrFunction) {
  if (fn.blocks.length !== 1) return;
  const { instrs, terminator } = fn.blocks[0]!;
  if (instrs.length !== 8 && instrs.length !== 9) return;
  const [keys, zero] = instrs;
  if (!isRuntimeCall(keys, objectStaticHelper("keys")) || keys.args.length !== 1 || keys.result === null) return;
  const boxed = instrs[2]?.kind === "box";
  const [init, start, index, loop, read, result] = instrs.slice(boxed ? 3 : 2);
  if (
    (!boxed && instrs.length !== 8) ||
    loop?.kind !== "for.loop" ||
    read?.kind !== "slot.read" ||
    terminator.kind !== "return" ||
    terminator.values.length !== 1 ||
    (result &&
      ((result.kind !== "dyn.to_number" && result.kind !== "box") ||
        boxed !== (result.kind === "dyn.to_number") ||
        result.value !== read.result)) ||
    (terminator.values[0] !== read.result && terminator.values[0] !== result?.result)
  )
    return;
  const head = scanHead(loop, true);
  const owner = keys.args[0]!;
  const slot = initializedAtZero(zero!, init!, boxed ? instrs[2] : undefined);
  const cursor = initializedAtZero(start!, index!);
  if (
    slot === undefined ||
    cursor === undefined ||
    cursor === slot ||
    read.slotIndex !== slot ||
    !fn.params.some((p) => p.value === owner) ||
    head?.receiver !== keys.result ||
    head.slot !== cursor ||
    !addsField(loop.body, owner, keys.result, cursor, slot, boxed)
  )
    return;
  return { owner, loop, slot, end: instrs.indexOf(read), boxed };
}
