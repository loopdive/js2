// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayLikeReceiver, defineIndex, indexKey, lengthOfArrayLike, STRING_ELEMENTS } from "./dynamic-array-like.js";
import { arraySpeciesCreate, isArrayValue } from "./dynamic-array-species.js";
import { indexLoop, indexSearch, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, booleanConst, numberConst, statementIf } from "./dynamic-value-types.js";

/**
 * §23.1.3.15 / §23.1.3.6 / §23.1.3.8. Snapshot length before checking IsCallable, then inspect each live property;
 * filter creates its result (ArraySpeciesCreate) after the check and before the first visit.
 */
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
        const visits = visitor(b, instr, object, callback, thisArg);
        return [
          ...read.instrs,
          ...callable.instrs,
          b.branch(callable.cond, (s) => METHODS[method](b, instr, visits, length, s), invalid, r, CARRIER),
        ];
      };
    return arrayLikeReceiver(b, call, method, STRING_ELEMENTS, iterate, result);
  };

/** The visit of one index: Has, then for a present element Get and the callback's call. */
interface Visitor {
  readonly object: IrValueId;
  readonly zero: IrValueId;
  /** Its definitions (`zero`, the callback's `this`), which every iteration emits before its loop. */
  readonly start: IrInstr[];
  /** ToString(`index`) into `key`, then Has(object, `key`) into `has`. */
  present(index: IrValueId, key: IrValueId, has: IrValueId): IrInstr[];
  /** Get(object, `key`) into `value`, call the callback with it, then ToBoolean of its answer into `truth`. */
  apply(index: IrValueId, key: IrValueId, value: IrValueId, truth?: IrValueId): IrInstr[];
}

function visitor(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  object: IrValueId,
  callback: IrValueId,
  thisArg: IrValueId | undefined,
): Visitor {
  const zero = b.fresh();
  const receiver = thisArg ?? b.fresh();
  return {
    object,
    zero,
    start: [
      numberConst(0, zero),
      ...(thisArg === undefined ? [b.intrinsic(instr, "js.value.undefined", [], receiver)] : []),
    ],
    present: (index, key, has) => [...indexKey(b, index, key), realmCall("js.object.has", [object, key], has)],
    apply: (index, key, value, truth) => {
      const [boxedIndex, answer] = [b.fresh(), b.fresh()];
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
      return [
        realmCall("js.object.get", [object, key, object], value),
        b.intrinsic(instr, "js.number.box", [index], boxedIndex),
        ...invoke,
        ...(truth === undefined ? [] : [b.intrinsic(instr, "js.value.to_boolean", [answer], truth)]),
      ];
    },
  };
}

type Iteration = (
  b: ObjectStaticBuilders,
  instr: IrInstr,
  v: Visitor,
  length: IrValueId,
  result: IrValueId,
) => IrInstr[];

const forEach: Iteration = (b, instr, v, length, result) => [
  ...v.start,
  ...indexLoop(b, "forEach index", v.zero, length, (index) => {
    const [key, has, value] = [b.fresh(), b.fresh(), b.fresh()];
    return [...v.present(index, key, has), statementIf(has, v.apply(index, key, value))];
  }),
  b.intrinsic(instr, "js.value.undefined", [], result),
];

/** Every stops at the first present element whose callback returns a falsy value. A hole cannot stop it. */
const every: Iteration = (b, instr, v, length, result) => {
  const rejects = (index: IrValueId, rejected: IrValueId): IrInstr[] => {
    const [key, has] = [b.fresh(), b.fresh()];
    const call = (r: IrValueId): IrInstr[] => {
      const [value, truth] = [b.fresh(), b.fresh()];
      return [
        ...v.apply(index, key, value, truth),
        { kind: "unary", op: "i32.eqz", rand: truth, result: r, resultType: BOOLEAN },
      ];
    };
    return [...v.present(index, key, has), b.branch(has, call, (r) => [booleanConst(false, r)], rejected, BOOLEAN)];
  };
  const [stopped, all] = [b.fresh(), b.fresh()];
  return [
    ...v.start,
    ...indexSearch(b, "every index", v.zero, length, rejects, stopped),
    { kind: "binary", op: "f64.eq", lhs: stopped, rhs: length, result: all, resultType: BOOLEAN },
    b.intrinsic(instr, "js.boolean.box", [all], result),
  ];
};

/** Filter defines each selected element at the next index of its result (CreateDataPropertyOrThrow). */
const filter: Iteration = (b, instr, v, length, result) => {
  const [isArray, descriptor] = [b.fresh(), b.fresh()];
  const next = b.slot("filter result index", { kind: "f64" });
  return [
    ...v.start,
    numberConst(FULL_DATA_DESCRIPTOR, descriptor),
    ...isArrayValue(b, instr, v.object, isArray),
    arraySpeciesCreate(b, instr, v.object, isArray, v.zero, result),
    writeSlot(next, v.zero),
    ...indexLoop(b, "filter index", v.zero, length, (index) => {
      const [key, has, value, selected, to, one, after] = Array.from({ length: 7 }, b.fresh);
      return [
        ...v.present(index, key, has),
        statementIf(has, [
          ...v.apply(index, key, value, selected),
          statementIf(selected, [
            readSlot(next, to),
            ...defineIndex(b, result, to, value, descriptor),
            numberConst(1, one),
            { kind: "binary", op: "f64.add", lhs: to, rhs: one, result: after, resultType: F64 },
            writeSlot(next, after),
          ]),
        ]),
      ];
    }),
  ];
};

const METHODS = { forEach, every, filter } as const;
type Method = keyof typeof METHODS;
