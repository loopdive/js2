// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { IR_CLOSURE_ARGUMENT, IR_CLOSURE_ARGUMENT_COUNT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind, type BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayLikeReceiver, defineIndex, indexKey, lengthOfArrayLike, setLength } from "./dynamic-array-like.js";
import { arraySpeciesCreate, isArrayValue } from "./dynamic-array-species.js";
import { indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { closureCall, realmCall, typeError } from "./dynamic-realm-calls.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import { isOrdinaryObject, type CarrierKind } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";

const METHOD = "concat";

/**
 * §23.1.3.2: create the result first, then for `this` and each argument snapshot the length of a spreadable one and
 * copy its present elements with Has/Get/Define.
 */
export function arrayConcat(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, args, argumentVector } = call;
  const build =
    (receiver: IrValueId) =>
    (out: IrValueId): IrInstr[] => {
      const [zero, limit, descriptor, receiverIsArray, lengthText, lengthKey, end] = Array.from({ length: 7 }, b.fresh);
      const position = b.slot("concat next index", { kind: "f64" });
      const define = (index: IrValueId, value: IrValueId) => defineIndex(b, out, index, value, descriptor);
      const append = (item: IrValueId, spread: IrValueId): IrInstr[] => {
        const [start, boxedLength, count, next, overflow] = Array.from({ length: 5 }, b.fresh);
        return [
          readSlot(position, start),
          b.branch(
            spread,
            (r) =>
              spreadsArrayLikes(b)
                ? lengthOfArrayLike(b, instr, item, r).instrs
                : [
                    realmCall("js.object.get", [item, lengthKey, item], boxedLength),
                    b.intrinsic(instr, "js.number.unbox", [boxedLength], r),
                  ],
            (r) => [numberConst(1, r)],
            count,
            F64,
          ),
          { kind: "binary", op: "f64.add", lhs: start, rhs: count, result: next, resultType: F64 },
          { kind: "binary", op: "f64.gt", lhs: next, rhs: limit, result: overflow, resultType: BOOLEAN },
          statementIf(
            overflow,
            typeError({ ...b, carrier: CARRIER }, "Array.prototype.concat result exceeds the maximum safe length"),
          ),
          statementIf(
            spread,
            indexLoop(b, "concat source index", zero, count, (index) => {
              const [key, has, element, target] = Array.from({ length: 4 }, b.fresh);
              return [
                ...indexKey(b, index, key),
                realmCall("js.object.has", [item, key], has),
                statementIf(has, [
                  realmCall("js.object.get", [item, key, item], element),
                  { kind: "binary", op: "f64.add", lhs: start, rhs: index, result: target, resultType: F64 },
                  ...define(target, element),
                ]),
              ];
            }),
            define(start, item),
          ),
          writeSlot(position, next),
        ];
      };
      const appendArgument = (item: IrValueId): IrInstr[] => {
        const spread = b.fresh();
        return [...isConcatSpreadable(b, instr, item, spread), ...append(item, spread)];
      };
      const appendArguments = (): IrInstr[] => {
        if (argumentVector === undefined) return args.flatMap(appendArgument);
        const count = b.fresh();
        return [
          closureCall(IR_CLOSURE_ARGUMENT_COUNT, [argumentVector], count, F64),
          ...indexLoop(b, "concat argument index", zero, count, (index) => {
            const item = b.fresh();
            return [closureCall(IR_CLOSURE_ARGUMENT, [argumentVector, index], item), ...appendArgument(item)];
          }),
        ];
      };
      return [
        numberConst(0, zero),
        numberConst(Number.MAX_SAFE_INTEGER, limit),
        numberConst(FULL_DATA_DESCRIPTOR, descriptor),
        b.text("length", lengthText),
        carried(lengthText, lengthKey),
        ...isArrayValue(b, instr, receiver, receiverIsArray),
        arraySpeciesCreate(b, instr, receiver, receiverIsArray, zero, out),
        writeSlot(position, zero),
        ...appendArgument(receiver),
        ...appendArguments(),
        readSlot(position, end),
        ...setLength(b, instr, METHOD, out, lengthKey, end),
      ];
    };
  return arrayLikeReceiver(b, call, METHOD, undefined, build, result);
}

/**
 * Whether a spreadable item may be other than an Array: only an object with `@@isConcatSpreadable`, which needs a Symbol
 * value. Otherwise every spreadable item is an Array, whose `length` is a Number that needs no LengthOfArrayLike (whose
 * ToPrimitive a program naming a `Symbol` binding of its own refuses).
 */
const spreadsArrayLikes = (b: ObjectStaticBuilders): boolean => b.admitted.includes("symbol");

/**
 * §23.1.3.2.1 IsConcatSpreadable(`item`) into the Boolean `answer`: an object's `@@isConcatSpreadable`, where it is not
 * `undefined`, decides by ToBoolean, else IsArray.
 */
function isConcatSpreadable(b: ObjectStaticBuilders, instr: IrInstr, item: IrValueId, answer: IrValueId): IrInstr[] {
  if (!spreadsArrayLikes(b)) return isArrayValue(b, instr, item, answer);
  const ofObject = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    const [key, spreadable, absent] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      ...wellKnownSymbol(b, "isConcatSpreadable", key),
      realmCall("js.object.get", [item, key, item], spreadable),
      ...b.anyKind(instr, ["undefined"], spreadable, absent),
      b.branch(
        absent,
        arrayBrandOfKind(b, item, kind),
        (s) => [b.intrinsic(instr, "js.value.to_boolean", [spreadable], s)],
        r,
        BOOLEAN,
      ),
    ];
  };
  return b.kindChain(
    instr,
    item,
    answer,
    (kind, r) => (isOrdinaryObject(kind) || kind === "function" ? ofObject(kind, r) : [booleanConst(false, r)]),
    b.kinds.kindsOf(item),
    BOOLEAN,
  );
}
