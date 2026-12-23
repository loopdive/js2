// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { IR_CLOSURE_ARGUMENT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Call } from "./builtin-method-algorithms.js";
import { arrayLikeObject, indexKey, lengthOfArrayLike } from "./dynamic-array-like.js";
import { indexLoop, readSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount, argumentOf, closureCall, getNamed, realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, numberConst, statementIf } from "./dynamic-value-types.js";
import { appendText, emptyText } from "./slot-instrs.js";

/** String.raw (§22.1.2.4). Argument zero is the template. Substitution i
 * precedes segment i for i > 0, and a missing argument differs from undefined. */
export function stringRaw(b: ObjectStaticBuilders, instr: Call, vector: IrValueId, result: IrValueId): IrInstr[] {
  const template = argumentOf(b, vector, 0);
  const [object, raw, segments, length, count, zero] = Array.from({ length: 6 }, b.fresh);
  const output = b.slot("String.raw output", { kind: "externref" });
  const get = getNamed(b, object, "raw", raw);
  const toObject = (value: IrValueId, target: IrValueId) =>
    arrayLikeObject(b, instr, value, b.kinds.kindsOf(value), "String.raw", undefined, target);
  const append = (value: IrValueId) => {
    const text = b.fresh();
    return [...b.stringOf(instr, value, text), ...appendText(b, instr, output, text)];
  };
  const visit = (index: IrValueId): IrInstr[] => {
    const [nonfirst, present, substitution, key, segment] = Array.from({ length: 5 }, b.fresh);
    return [
      { kind: "binary", op: "f64.gt", lhs: index, rhs: zero, result: nonfirst, resultType: BOOLEAN },
      statementIf(nonfirst, [
        { kind: "binary", op: "f64.lt", lhs: index, rhs: count, result: present, resultType: BOOLEAN },
        statementIf(present, [
          closureCall(IR_CLOSURE_ARGUMENT, [vector, index], substitution),
          ...append(substitution),
        ]),
      ]),
      ...indexKey(b, index, key),
      realmCall("js.object.get", [segments, key, segments], segment),
      ...append(segment),
    ];
  };
  return [
    ...template.instrs,
    ...toObject(template.value, object),
    ...get.instrs,
    get.get,
    ...toObject(raw, segments),
    ...lengthOfArrayLike(b, instr, segments, length).instrs,
    argumentCount(vector, count),
    numberConst(0, zero),
    ...emptyText(b, output),
    ...indexLoop(b, "String.raw index", zero, length, visit),
    readSlot(output, result, CARRIER),
  ];
}
