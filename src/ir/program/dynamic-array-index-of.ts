// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { indexKey, wherePositive, type ElementsOf } from "./dynamic-array-like.js";
import { indexSearch } from "./dynamic-index-loop.js";
import { relativeIndex } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, numberConst } from "./dynamic-value-types.js";

const METHOD = "indexOf";
/** The run-time abort on a String or String object: the realm lacks a String's own index properties. */
const STRING_INDICES = "Array.prototype.indexOf on a String: the realm lacks its index properties";

/**
 * Array.prototype.indexOf (§23.1.3.17), and (#8070) %TypedArray.prototype%.indexOf over `elementsOf`: the first index
 * from the relative index of fromIndex whose element is present and strictly equal to the search element, else -1; an
 * empty receiver answers -1 before fromIndex is converted.
 */
export const arrayIndexOf =
  (elementsOf: ElementsOf) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const {
      instr,
      args: [search, fromIndex],
    } = call;
    const elements = elementsOf(b, call, METHOD);
    const notFound = (r: IrValueId): IrInstr[] => {
      const number = b.fresh();
      return [numberConst(-1, number), b.intrinsic(instr, "js.number.box", [number], r)];
    };
    const find =
      (object: IrValueId) =>
      (r: IrValueId): IrInstr[] => {
        const [length, start, stopped, hit] = Array.from({ length: 4 }, b.fresh);
        const element = search ?? b.fresh();
        const matches = (index: IrValueId, found: IrValueId): IrInstr[] => {
          const [key, present] = [b.fresh(), b.fresh()];
          return [
            ...indexKey(b, index, key),
            realmCall("js.object.has", [object, key], present),
            b.branch(
              present,
              (s) => {
                const value = b.fresh();
                return [
                  realmCall("js.object.get", [object, key, object], value),
                  b.intrinsic(instr, "js.value.strict_eq", [value, element], s),
                ];
              },
              (s) => [booleanConst(false, s)],
              found,
              BOOLEAN,
            ),
          ];
        };
        return [
          ...elements.length(object, length),
          ...wherePositive(
            b,
            length,
            (s) => [
              ...(search === undefined ? [b.intrinsic(instr, "js.value.undefined", [], element)] : []),
              ...relativeIndex(b, instr, fromIndex, length, start),
              ...indexSearch(b, `${METHOD} index`, start, length, matches, stopped),
              { kind: "binary", op: "f64.lt", lhs: stopped, rhs: length, result: hit, resultType: BOOLEAN },
              b.branch(hit, (t) => [b.intrinsic(instr, "js.number.box", [stopped], t)], notFound, s, CARRIER),
            ],
            notFound,
            r,
          ),
        ];
      };
    return elements.receive(find, result, (r) => b.abort(instr, STRING_INDICES, r));
  };
