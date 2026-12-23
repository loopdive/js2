// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { IR_CLOSURE_ARGUMENT, IR_CLOSURE_ARGUMENT_COUNT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayLikeReceiver, copyPresent, defineIndex, lengthOfArrayLike, setLength } from "./dynamic-array-like.js";
import { arraySpeciesCreate, isArrayValue } from "./dynamic-array-species.js";
import { indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { closureCall, typeError } from "./dynamic-realm-calls.js";
import { readSymbolProperty, wellKnownSymbol } from "./dynamic-symbol.js";
import { IS_OBJECT } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";

const METHOD = "concat";

/**
 * §23.1.3.2.1 IsConcatSpreadable(`item`): an object's `@@isConcatSpreadable` decides by ToBoolean unless it is
 * `undefined`, then IsArray does, (#8254) after the Get, which may revoke the proxy `item`; a primitive is never spread.
 * Where the program holds no Symbol (then it holds no proxy either) no property has the key, and IsArray decides.
 */
function concatSpreadable(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  item: IrValueId,
): { readonly instrs: IrInstr[]; readonly spread: IrValueId } {
  const spread = b.fresh();
  if (!b.admitted.includes("symbol")) return { instrs: isArrayValue(b, instr, item, spread), spread };
  const object = (r: IrValueId): IrInstr[] => {
    const [key, flag, absent] = Array.from({ length: 3 }, b.fresh);
    return [
      ...wellKnownSymbol(b, "isConcatSpreadable", key),
      ...readSymbolProperty(b, instr, item, key, ["undefined"], flag, absent),
      b.branch(
        absent,
        (s) => isArrayValue(b, instr, item, s),
        (s) => [b.intrinsic(instr, "js.value.to_boolean", [flag], s)],
        r,
        BOOLEAN,
      ),
    ];
  };
  const instrs = b.answeringProxies.kindChain(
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
      const append = (item: IrValueId): IrInstr[] => {
        const { instrs, spread } = concatSpreadable(b, instr, item);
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
            indexLoop(b, "concat source index", zero, count, (index) =>
              copyPresent(b, item, index, out, { op: "f64.add", by: start }, descriptor),
            ),
            define(start, item),
          ),
          writeSlot(position, next),
        ];
      };
      const appendArguments = (): IrInstr[] => {
        if (argumentVector === undefined) return args.flatMap(append);
        const count = b.fresh();
        return [
          closureCall(IR_CLOSURE_ARGUMENT_COUNT, [argumentVector], count, F64),
          ...indexLoop(b, "concat argument index", zero, count, (index) => {
            const item = b.fresh();
            return [closureCall(IR_CLOSURE_ARGUMENT, [argumentVector, index], item), ...append(item)];
          }),
        ];
      };
      return [
        numberConst(0, zero),
        numberConst(Number.MAX_SAFE_INTEGER, limit),
        numberConst(FULL_DATA_DESCRIPTOR, descriptor),
        ...isArrayValue(b, instr, receiver, receiverIsArray),
        arraySpeciesCreate(b, instr, receiver, receiverIsArray, zero, out),
        writeSlot(position, zero),
        ...append(receiver),
        ...appendArguments(),
        readSlot(position, end),
        b.text("length", lengthText),
        carried(lengthText, lengthKey),
        ...setLength(b, instr, METHOD, out, lengthKey, end),
      ];
    };
  return arrayLikeReceiver(b, call, METHOD, undefined, build, result);
}
