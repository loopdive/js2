// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9857) Which operations of the runtime may run a function of the program that they do not name. */
import { forEachBodyInstruction } from "../core/node-questions.js";
import type { IrFunction, IrInstrCall, IrValueId } from "../core/nodes.js";
import type { RuntimeOperation } from "./runtime-operations.js";

/** Asks for the calls of one program. `hasAccessors`: a property may have a getter or a setter that is a function of it. */
export function closureRunsOf(hasAccessors: boolean) {
  const texts = new Map<IrFunction, ReadonlyMap<IrValueId, string>>();
  /** The key of a property, where it is written out. */
  const keyOf = (fn: IrFunction, { args }: IrInstrCall): string | undefined => {
    let known = texts.get(fn);
    if (!known) texts.set(fn, (known = stringsIn(fn)));
    return known.get(args[1]!);
  };
  return (fn: IrFunction, call: IrInstrCall, { runs }: RuntimeOperation): boolean => {
    const usesAccessors = runs === "accessors" || runs === "accessors or length conversion";
    if (runs === "closures" || (usesAccessors && hasAccessors)) return true;
    const converts = runs === "length conversion" || runs === "accessors or length conversion";
    return converts && (keyOf(fn, call) ?? "length") === "length";
  };
}

function stringsIn(fn: IrFunction): ReadonlyMap<IrValueId, string> {
  const strings = new Map<IrValueId, string>();
  forEachBodyInstruction(fn, (instr) => {
    if (instr.result === null) return;
    // A key is handed over as a value of any type.
    const text = instr.kind === "coerce.to_externref" ? strings.get(instr.value) : undefined;
    if (instr.kind === "string.const") strings.set(instr.result, instr.value);
    else if (text !== undefined) strings.set(instr.result, text);
  });
  return strings;
}
