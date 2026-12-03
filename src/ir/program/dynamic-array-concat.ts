// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { FULL_DATA_DESCRIPTOR } from "../../shared/contracts/descriptor-word.js";
import { IR_CLOSURE_ARGUMENT, IR_CLOSURE_ARGUMENT_COUNT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind, type BuiltinCall } from "./builtin-method-algorithms.js";
import { arrayLikeReceiver, indexKey, setLength } from "./dynamic-array-like.js";
import { indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { closureCall, getNamed, realmCall, typeError, typeErrorAnswer } from "./dynamic-realm-calls.js";
import { gap } from "./dynamic-value-gap.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";

const METHOD = "concat";

/** ArraySpeciesCreate must Get an array receiver's constructor before copying any elements. */
function createResult(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  isArray: IrValueId,
  zero: IrValueId,
  result: IrValueId,
): IrInstr {
  const ordinary = (r: IrValueId) => [realmCall("js.object.create-array", [zero], r)];
  const fromConstructor = (r: IrValueId): IrInstr[] => {
    const [ctor, valid] = [b.fresh(), b.fresh()];
    const read = getNamed(b, receiver, "constructor", ctor);
    // In the symbol-free Prepared realm only %Array% has an intrinsic @@species, returning itself.
    // Other functions have fixed intrinsic prototype chains, and ordinary object creation cannot link a function
    // as [[Prototype]] (dynamic-object-statics.ts and dynamic-function-operations.ts). Their species is undefined.
    return [
      ...read.instrs,
      read.get,
      ...b.anyKind(instr, ["undefined", "object", "function"], ctor, valid),
      b.branch(
        valid,
        ordinary,
        (s) => typeErrorAnswer(b, instr, "object.constructor[Symbol.species] is not a constructor", s),
        r,
        CARRIER,
      ),
    ];
  };
  return b.branch(isArray, fromConstructor, ordinary, result, CARRIER);
}

/** §23.1.3.2: create the result first, snapshot each spread length, and copy present elements with Has/Get/Define. */
export function arrayConcat(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  if (b.program.objects.namesSymbol) gap("Array.prototype.concat in a program that names 'Symbol'");
  const { instr, args, argumentVector } = call;
  const arrayBrand = (value: IrValueId, answer: IrValueId) =>
    b.kindChain(
      instr,
      value,
      answer,
      (kind, r) => arrayBrandOfKind(b, value, kind)(r),
      b.kinds.kindsOf(value),
      BOOLEAN,
    );
  const build =
    (receiver: IrValueId) =>
    (out: IrValueId): IrInstr[] => {
      const [zero, limit, descriptor, receiverIsArray, lengthText, lengthKey, end] = Array.from({ length: 7 }, b.fresh);
      const position = b.slot("concat next index", { kind: "f64" });
      const define = (index: IrValueId, value: IrValueId): IrInstr[] => {
        const key = b.fresh();
        return [...indexKey(b, index, key), realmCall("js.object.define-data", [out, key, value, descriptor])];
      };
      const append = (item: IrValueId, spread: IrValueId): IrInstr[] => {
        const [start, boxedLength, count, next, overflow] = Array.from({ length: 5 }, b.fresh);
        return [
          readSlot(position, start),
          b.branch(
            spread,
            (r) => [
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
        return [...arrayBrand(item, spread), ...append(item, spread)];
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
        ...arrayBrand(receiver, receiverIsArray),
        createResult(b, instr, receiver, receiverIsArray, zero, out),
        writeSlot(position, zero),
        ...append(receiver, receiverIsArray),
        ...appendArguments(),
        readSlot(position, end),
        ...setLength(b, instr, METHOD, out, lengthKey, end),
      ];
    };
  return arrayLikeReceiver(b, call, METHOD, undefined, build, result);
}
