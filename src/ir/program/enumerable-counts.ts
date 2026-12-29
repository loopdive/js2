// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A for-in that counts truthy entries without exposing any key or intermediate value. */
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import { unitIncrement } from "../analysis/loop-slots.js";
import { calledIntrinsic } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrInstrForLoop, IrValueId } from "../core/nodes.js";
import { statementIf, writeSlot } from "../core/statements.js";
import type { MemberAccessBuilders } from "./dynamic-member-access.js";
import { atPlaceOf } from "./expansion-places.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { booleanOf, F64, i32Const } from "./dynamic-value-types.js";

type Lower = (run: readonly IrInstr[]) => IrInstr[];

/** The condition, lookup and increment all use the same local cursor. */
export function walksList(loop: IrInstrForLoop, slot: number, length: IrValueId, keys: IrValueId) {
  if (loop.params?.length || loop.cond.length !== 2) return false;
  const [index, test] = loop.cond;
  const [read, key] = loop.body;
  return (
    index?.kind === "slot.read" &&
    index.slotIndex === slot &&
    test?.kind === "binary" &&
    test.op === "i32.lt_s" &&
    test.lhs === index.result &&
    test.rhs === length &&
    test.result === loop.condValue &&
    read?.kind === "slot.read" &&
    read.slotIndex === slot &&
    key?.kind === "call" &&
    calledIntrinsic(key) === "js.object.key-list-get" &&
    key.args[0] === keys &&
    key.args[1] === read.result &&
    unitIncrement(loop.update, slot, "i32")
  );
}

export function listedEntry(loop: IrInstrForLoop, owner: IrValueId) {
  const [, key, has, visit] = loop.body;
  if (
    loop.body.length !== 4 ||
    has?.kind !== "call" ||
    calledIntrinsic(has) !== "js.object.has" ||
    has.args[0] !== owner ||
    has.args[1] !== key!.result ||
    visit?.kind !== "if.stmt" ||
    visit.cond !== has.result ||
    visit.else.length
  )
    return;
  return { key: key!.result, body: visit.then };
}

/** Only a lexical iteration key, immediately read on the same receiver on presence. */
function countsEntry(loop: IrInstrForLoop, owner: IrValueId, count: number) {
  const entry = listedEntry(loop, owner);
  if (!entry || entry.body.length !== 3) return false;
  const [get, truth, hit] = entry.body;
  if (
    get?.kind !== "dyn.member_get" ||
    get.recv !== owner ||
    get.key !== entry.key ||
    truth?.kind !== "dyn.truthy" ||
    truth.value !== get.result ||
    hit?.kind !== "if.stmt" ||
    hit.cond !== truth.result ||
    hit.else.length
  )
    return false;
  // A discarded assignment expression can still box its numeric result.
  const body = hit.then;
  if (body.length !== 5) return unitIncrement(body, count);
  const box = body[3]!;
  return box.kind === "box" && box.value === body[2]!.result && unitIncrement([...body.slice(0, 3), body[4]!], count);
}

function reduction(fn: IrFunction) {
  if (fn.blocks.length !== 1) return;
  const { instrs, terminator } = fn.blocks[0]!;
  if (instrs.length !== 8 && instrs.length !== 9) return;
  const [zero, init, keys, len, start, index, loop, read, box] = instrs;
  if (
    zero?.kind !== "const" ||
    zero.value.kind !== "f64" ||
    !Object.is(zero.value.value, 0) ||
    init?.kind !== "slot.write" ||
    init.value !== zero.result ||
    keys?.kind !== "call" ||
    calledIntrinsic(keys) !== "js.object.for-in-keys" ||
    keys.result === null ||
    len?.kind !== "call" ||
    calledIntrinsic(len) !== "js.object.key-list-length" ||
    len.args[0] !== keys.result ||
    len.result === null ||
    start?.kind !== "const" ||
    start.value.kind !== "i32" ||
    start.value.value !== 0 ||
    index?.kind !== "slot.write" ||
    index.value !== start.result ||
    index.slotIndex === init.slotIndex ||
    loop?.kind !== "for.loop" ||
    read?.kind !== "slot.read" ||
    read.slotIndex !== init.slotIndex ||
    (box && (box.kind !== "box" || box.value !== read.result)) ||
    terminator.kind !== "return" ||
    terminator.values.length !== 1 ||
    (terminator.values[0] !== read.result && terminator.values[0] !== box?.result)
  )
    return;
  const owner = keys.args[0]!;
  if (
    !fn.params.some((p) => p.value === owner) ||
    !walksList(loop, index.slotIndex, len.result, keys.result) ||
    !countsEntry(loop, owner, init.slotIndex)
  )
    return;
  return { owner, loop, slot: init.slotIndex, end: instrs.indexOf(read) };
}

export function enumerableCount(fn: IrFunction, b: MemberAccessBuilders, lower: Lower): Lower | undefined {
  const plan = reduction(fn);
  if (!plan || forcesMiss()) return;
  return (run) => {
    const [count, zero, hit, number] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    return [
      ...atPlaceOf(plan.loop, [
        realmCall("js.object.try-count-truthy", [plan.owner], count),
        i32Const(0, zero),
        booleanOf("i32.ge_s", count, zero, hit),
        statementIf(
          hit,
          [
            { kind: "unary", op: "f64.convert_i32_s", rand: count, result: number, resultType: F64 },
            writeSlot(plan.slot, number),
          ],
          lower(run.slice(0, plan.end)),
        ),
      ]),
      ...lower(run.slice(plan.end)),
    ];
  };
}
