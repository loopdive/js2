// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayLikeReceiver, indexKey, lengthOfArrayLike, STRING_ELEMENTS } from "./dynamic-array-like.js";
import { indexLoop, indexSearch } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, numberConst, statementIf } from "./dynamic-value-types.js";

type Method = "forEach" | "every";

/** §23.1.3.15 / §23.1.3.6. Snapshot length before checking IsCallable, then inspect each live property. */
export const arrayCallback =
  (method: Method) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const {
      instr,
      args: [callback, thisArg],
    } = call;
    const invalid = (r: IrValueId) => typeErrorAnswer(b, instr, "Array callback is not callable", r);
    const iterate =
      (object: IrValueId) =>
      (r: IrValueId): IrInstr[] => {
        const length = b.fresh();
        const read = lengthOfArrayLike(b, instr, object, length);
        if (callback === undefined) return [...read.instrs, ...invalid(r)];
        const callable = b.holds(instr, callback, ["function"]);
        return [
          ...read.instrs,
          ...callable.instrs,
          b.branch(
            callable.cond,
            (s) => visitIndices(b, instr, method, object, length, callback, thisArg, s),
            invalid,
            r,
            CARRIER,
          ),
        ];
      };
    return arrayLikeReceiver(b, call, method, STRING_ELEMENTS, iterate, result);
  };

function visitIndices(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: Method,
  object: IrValueId,
  length: IrValueId,
  callback: IrValueId,
  thisArg: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const zero = b.fresh();
  const receiver = thisArg ?? b.fresh();
  const start = [
    numberConst(0, zero),
    ...(thisArg === undefined ? [b.intrinsic(instr, "js.value.undefined", [], receiver)] : []),
  ];
  // Every stops at the first present element whose callback returns a falsy value. A hole cannot stop it.
  const visit = (index: IrValueId, rejected?: IrValueId): IrInstr[] => {
    const [key, present, value, boxedIndex, answer] = Array.from({ length: 5 }, b.fresh);
    const invoke: IrInstr[] = b.program.objects.functions
      ? [
          {
            kind: "call",
            target: irClosureMethodReference(3),
            args: [receiver, callback, value, boxedIndex, object],
            result: answer,
            resultType: CARRIER,
          },
        ]
      : b.abort(instr, "Array callback requires the realm's function dispatcher", answer);
    const apply: IrInstr[] = [
      realmCall("js.object.get", [object, key, object], value),
      b.intrinsic(instr, "js.number.box", [index], boxedIndex),
      ...invoke,
    ];
    const has = [...indexKey(b, index, key), realmCall("js.object.has", [object, key], present)];
    if (rejected === undefined) return [...has, statementIf(present, apply)];
    const truth = b.fresh();
    return [
      ...has,
      b.branch(
        present,
        (r) => [
          ...apply,
          b.intrinsic(instr, "js.value.to_boolean", [answer], truth),
          { kind: "unary", op: "i32.eqz", rand: truth, result: r, resultType: BOOLEAN },
        ],
        (r) => [booleanConst(false, r)],
        rejected,
        BOOLEAN,
      ),
    ];
  };
  if (method === "forEach")
    return [
      ...start,
      ...indexLoop(b, "forEach index", zero, length, visit),
      b.intrinsic(instr, "js.value.undefined", [], result),
    ];
  const [stopped, all] = [b.fresh(), b.fresh()];
  return [
    ...start,
    ...indexSearch(b, "every index", zero, length, visit, stopped),
    { kind: "binary", op: "f64.eq", lhs: stopped, rhs: length, result: all, resultType: BOOLEAN },
    b.intrinsic(instr, "js.boolean.box", [all], result),
  ];
}
