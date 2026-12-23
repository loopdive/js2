// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { STRING_ELEMENTS, type ElementsOf } from "./dynamic-array-like.js";
import { getIndex } from "./dynamic-index-operations.js";
import { relativePosition } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { CARRIER, booleanOf, numberConst } from "./dynamic-value-types.js";

/**
 * (#8512) Array.prototype.at (§23.1.3.1), and %TypedArray.prototype%.at (§23.2.3.1) over `elementsOf`: the element at
 * the relative position, `undefined` where that lies outside the receiver.
 */
export const arrayAt =
  (elementsOf: ElementsOf) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const elements = elementsOf(b, call, "at");
    const at =
      (object: IrValueId) =>
      (r: IrValueId): IrInstr[] => {
        const [length, index, zero, fromStart, beforeEnd, within] = Array.from({ length: 6 }, b.fresh);
        return [
          ...elements.length(object, length),
          ...relativePosition(b, call.instr, call.args[0], length, index),
          numberConst(0, zero),
          booleanOf("f64.le", zero, index, fromStart),
          booleanOf("f64.lt", index, length, beforeEnd),
          booleanOf("i32.and", fromStart, beforeEnd, within),
          b.branch(
            within,
            (s) => [getIndex(object, index, s)],
            (s) => [b.intrinsic(call.instr, "js.value.undefined", [], s)],
            r,
            CARRIER,
          ),
        ];
      };
    return elements.receive(at, result, STRING_ELEMENTS);
  };
