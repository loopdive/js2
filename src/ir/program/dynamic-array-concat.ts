// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { IR_CLOSURE_ARGUMENT, IR_CLOSURE_ARGUMENT_COUNT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayLikeReceiver, defineIndex, indexKey, lengthOfArrayLike, setLength } from "./dynamic-array-like.js";
import { arraySpeciesCreate, isArrayValue } from "./dynamic-array-species.js";
import { indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { closureCall, realmCall, typeError } from "./dynamic-realm-calls.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import { IS_OBJECT } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";

const METHOD = "concat";

/**
 * §23.1.3.2.1 IsConcatSpreadable(`item`), given `isArray`, its IsArray: an object's `@@isConcatSpreadable` decides by
 * ToBoolean unless it is `undefined`, and a primitive is never spread. IsArray has no effect on a realm without
 * Proxy, so it may precede the Get. Where the program holds no Symbol no property has the key, and IsArray decides.
 */
function concatSpreadable(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  item: IrValueId,
  isArray: IrValueId,
): { readonly instrs: IrInstr[]; readonly spread: IrValueId } {
  if (!b.admitted.includes("symbol")) return { instrs: [], spread: isArray };
  const object = (r: IrValueId): IrInstr[] => {
    const [key, flag, absent, truth] = Array.from({ length: 4 }, b.fresh);
    return [
      ...wellKnownSymbol(b, "isConcatSpreadable", key),
      realmCall("js.object.get", [item, key, item], flag),
      ...b.anyKind(instr, ["undefined"], flag, absent),
      b.intrinsic(instr, "js.value.to_boolean", [flag], truth),
      { kind: "select", condition: absent, whenTrue: isArray, whenFalse: truth, result: r, resultType: BOOLEAN },
    ];
  };
  const spread = b.fresh();
  const instrs = b.kindChain(
    instr,
    item,
    spread,
    (kind, r) => (IS_OBJECT[kind] ? object(r) : [booleanConst(false, r)]),
    b.kinds.kindsOf(item),
    BOOLEAN,
  );
  return { instrs, spread };
}

/** §23.1.3.2: create the result first, snapshot each spread length, and copy present elements with Has/Get/Define. */
export function arrayConcat(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, args, argumentVector } = call;
  const build =
    (receiver: IrValueId) =>
    (out: IrValueId): IrInstr[] => {
      const [zero, limit, descriptor, receiverIsArray, lengthText, lengthKey, end] = Array.from({ length: 7 }, b.fresh);
      const position = b.slot("concat next index", { kind: "f64" });
      const define = (index: IrValueId, value: IrValueId) => defineIndex(b, out, index, value, descriptor);
      const append = (item: IrValueId, isArray: IrValueId): IrInstr[] => {
        const { instrs, spread } = concatSpreadable(b, instr, item, isArray);
        const [start, count, next, overflow] = Array.from({ length: 4 }, b.fresh);
        return [
          ...instrs,
          readSlot(position, start),
          b.branch(
            spread,
            (r) => lengthOfArrayLike(b, instr, item, r).instrs,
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
        const isArray = b.fresh();
        return [...isArrayValue(b, instr, item, isArray), ...append(item, isArray)];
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
        ...append(receiver, receiverIsArray),
        ...appendArguments(),
        readSlot(position, end),
        ...setLength(b, instr, METHOD, out, lengthKey, end),
      ];
    };
  return arrayLikeReceiver(b, call, METHOD, undefined, build, result);
}
