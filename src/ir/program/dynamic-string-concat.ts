// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { forEachArgument, readSlot } from "./dynamic-index-loop.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentCount } from "./dynamic-realm-calls.js";
import { CARRIER, numberConst } from "./dynamic-value-types.js";
import { appendText, startText } from "./slot-instrs.js";

/**
 * §22.1.3.5: the receiver's ToString, then each argument's left to right (each can call the program's code), joined.
 * A call through a value passes its arguments as a vector of any length.
 */
export function stringConcat(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args, argumentVector } = call;
  const output = b.slot("concat output", { kind: "externref" });
  const text = b.fresh();
  const append = (value: IrValueId): IrInstr[] => {
    const converted = b.fresh();
    return [...b.stringOf(instr, value, converted), ...appendText(b, instr, output, converted)];
  };
  const appendArguments = (): IrInstr[] => {
    if (argumentVector === undefined) return args.flatMap(append);
    const [count, zero] = [b.fresh(), b.fresh()];
    return [
      argumentCount(argumentVector, count),
      numberConst(0, zero),
      ...forEachArgument(b, "concat argument index", argumentVector, zero, count, append),
    ];
  };
  return [
    ...b.stringOf(instr, receiver, text),
    ...startText(b, output, text),
    ...appendArguments(),
    readSlot(output, result, CARRIER),
  ];
}
