// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { arrayBrandOfKind, type ReceiverCall } from "./builtin-method-algorithms.js";
import { argumentsFrom } from "./dynamic-array-arguments.js";
import { arrayLikeReceiver, createDataProperty, indexElement, indexKey, setLength } from "./dynamic-array-like.js";
import { arraySpeciesCreate } from "./dynamic-array-species.js";
import { indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeError } from "./dynamic-realm-calls.js";
import {
  BOOLEAN,
  CARRIER,
  F64,
  booleanOf,
  carried,
  numberConst,
  numberOf,
  statementIf,
} from "./dynamic-value-types.js";

const METHOD = "concat";

/** §23.1.3.2: create the result first, snapshot each spread length, and copy present elements with Has/Get/Define. */
export function arrayConcat(b: ObjectStaticBuilders, call: ReceiverCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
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
      const [zero, limit, receiverIsArray, lengthText, lengthKey, end] = Array.from({ length: 6 }, b.fresh);
      const position = b.slot("concat next index", { kind: "f64" });
      const define = (index: IrValueId, value: IrValueId): IrInstr[] => {
        const key = b.fresh();
        return [...indexKey(b, index, key), ...createDataProperty(b, out, key, value)];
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
          numberOf("f64.add", start, count, next),
          booleanOf("f64.gt", next, limit, overflow),
          statementIf(
            overflow,
            typeError({ ...b, carrier: CARRIER }, "Array.prototype.concat result exceeds the maximum safe length"),
          ),
          statementIf(
            spread,
            indexLoop(b, "concat source index", zero, count, (index) => {
              const [value, target] = [b.fresh(), b.fresh()];
              const element = indexElement(b, item, index);
              return [
                ...element.has,
                statementIf(element.present, [
                  element.get(value),
                  numberOf("f64.add", start, index, target),
                  ...define(target, value),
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
      const items = argumentsFrom(b, call, 0);
      return [
        numberConst(0, zero),
        numberConst(Number.MAX_SAFE_INTEGER, limit),
        b.text("length", lengthText),
        carried(lengthText, lengthKey),
        ...arrayBrand(receiver, receiverIsArray),
        arraySpeciesCreate(b, instr, receiver, receiverIsArray, zero, out),
        writeSlot(position, zero),
        ...append(receiver, receiverIsArray),
        ...items.instrs,
        ...items.each("concat argument index", appendArgument),
        readSlot(position, end),
        ...setLength(b, instr, METHOD, out, lengthKey, end),
      ];
    };
  return arrayLikeReceiver(b, call, METHOD, undefined, build, result);
}
