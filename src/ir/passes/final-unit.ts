// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A private string may be replaced by its final nonempty piece if all observations
 * together compute charCodeAt(length - 1). Empty strings still produce NaN. */
import { calledIntrinsic, intrinsicInput, isDirectUnitCall, isPlainCarrier } from "../core/node-questions.js";
import type { IrInstr, IrValueId } from "../nodes.js";
import type { Definitions } from "../analysis/speculation.js";
import { flattenChoice } from "./read-flat-strings.js";

/** Only walk a value once its expected number of uses is accounted for.
 * This includes terminators and implicit operands such as the two results of an if. */
export function finalUnit(i: IrInstr, defs: Definitions, counts: Uint32Array) {
  if (i.kind !== "if" || i.then.length !== 2) return;
  const [read, number] = i.then;
  if (
    read?.kind !== "call" ||
    calledIntrinsic(read) !== "js.object.flat-string-unit" ||
    number?.kind !== "unary" ||
    number.op !== "f64.convert_i32_s" ||
    number.rand !== read.result ||
    number.result !== i.thenValue
  )
    return;
  const owned = (v: IrValueId, n = 1) => (counts[v] === n ? defs.get(v) : undefined);
  const check = owned(i.cond);
  if (check?.kind !== "binary" || check.op !== "i32.lt_u" || read.args[1] !== check.lhs) return;
  const flat = owned(read.args[0]!);
  if (flat?.kind !== "if" || !flattenChoice(flat, defs) || counts[flat.cond] !== 1 || counts[flat.elseValue] !== 1)
    return;
  const index = owned(check.lhs, 2);
  const limit = owned(check.rhs);
  if (
    index?.kind !== "unary" ||
    index.op !== "i32.trunc_sat_f64_s" ||
    limit?.kind !== "unary" ||
    limit.op !== "i32.trunc_sat_f64_s"
  )
    return;
  const bound = owned(limit.rand);
  if (bound?.kind !== "string.len" || bound.provider || bound.inputEncoding || bound.value !== flat.thenValue) return;
  const sub = owned(index.rand);
  if (sub?.kind !== "binary" || sub.op !== "f64.sub") return;
  const one = defs.get(sub.rhs);
  if (one?.kind !== "const" || one.value.kind !== "f64" || one.value.value !== 1) return;
  const size = owned(sub.lhs);
  if (size?.kind !== "string.len" || size.provider || size.inputEncoding) return;
  const value = intrinsicInput(owned(size.value), "js.value.as_string");
  // The text feeds is-flat, both arms of the flatten choice and the bounds check.
  const source = intrinsicInput(owned(bound.value, 4), "js.value.as_string");
  if (source === undefined || value === undefined) return;
  const alias = owned(source);
  if (alias?.kind !== "coerce.to_externref" || alias.value !== value) return;
  const call = owned(value, 2);
  if (isDirectUnitCall(call) && isPlainCarrier(call.resultType) && call.alloc === undefined) return call;
}
