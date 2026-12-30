// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9058, #10594) Share the numeric key across ordinary and typed element probes. */
import { forcesMiss } from "../../shared/contracts/forced-misses.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { numberOrNaN, whereNumber } from "./dynamic-index-operations.js";
import type { MemberAccessBuilders, MemberSite } from "./dynamic-member-access.js";
import { probeRead } from "./dynamic-read-probes.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { BOOLEAN, booleanConst, booleanOf } from "./dynamic-value-types.js";

/** Read a numeric TypedArray element. NaN also denotes a miss, so let the full Get decide. */
function typedRead(b: MemberAccessBuilders, { instr, recv }: MemberSite, index: IrValueId, other: Arm): Arm {
  const [element, found] = [b.fresh(), b.fresh()];
  return (result) => [
    realmCall("js.object.typed-array-read-number", [recv, index], element),
    booleanOf("f64.eq", element, element, found),
    b.branch(found, (r) => [b.intrinsic(instr, "js.number.box", [element], r)], other, result, b.carrier),
  ];
}

export function typedElementOr(b: MemberAccessBuilders, site: MemberSite, other: Arm, result: IrValueId): IrInstr[] {
  const { instr, recv, key, mode } = site;
  if (mode.kind === "delete" || mode.receiver !== undefined) return other(result);
  const keys = b.kindsOf(key);
  if (!keys.includes("number") || !b.kindsOf(recv).includes("object")) return other(result);
  if (mode.kind === "read") {
    const dense = !mode.denseMiss && keys.length === 1 && b.objects.realmFamilies.has("array") && !forcesMiss();
    if (!dense && !b.typedArrayWrite) return other(result);
    const index = b.fresh();
    const fallback = b.typedArrayWrite ? typedRead(b, site, index, other) : other;
    const read = dense ? probeRead(b, "js.object.dense-element", recv, index, fallback) : fallback;
    return [...numberOrNaN(b, instr, key, index), ...read(result)];
  }
  if (!b.typedArrayWrite || mode.failure === "answer" || !b.kindsOf(mode.value).includes("number"))
    return other(result);
  const [index, found] = [b.fresh(), b.fresh()];
  const write: Arm = (r) => {
    const number = b.fresh();
    return [
      b.intrinsic(instr, "js.number.unbox", [mode.value], number),
      realmCall("js.object.typed-array-write-number", [recv, index, number], r),
    ];
  };
  return [
    ...numberOrNaN(b, instr, key, index),
    ...whereNumber(b, instr, mode.value, write, (r) => [booleanConst(false, r)], found, BOOLEAN),
    b.branch(found, (r) => [b.intrinsic(instr, "js.value.undefined", [], r)], other, result, b.carrier),
  ];
}
