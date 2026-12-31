// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9722) The object with the [[IsHTMLDDA]] internal slot (§B.3.6). The runtime keeps the one a program makes, and its
 * ToBoolean (`js.value.to_boolean`) knows it; `typeof` and `==` ask for it here, in a program that reads
 * `$262.IsHTMLDDA` (`ProgramObjects.emulatesUndefined`).
 */
import { forEachBodyInstruction } from "../core/node-questions.js";
import type { IrFunction, IrInstr, IrValueId } from "../core/nodes.js";
import type { IrType } from "../core/types.js";
import type { Arm, ChainBuilders } from "./dynamic-value-chains.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/** The legalized `__js2wasm_emulates_undefined(fn)`, which answers the realm's object: the first `fn`. */
export const emulateUndefined = (b: Pick<ChainBuilders, "intrinsic">, instr: Call): IrInstr[] => [
  b.intrinsic(instr, "js.value.emulate_undefined", [instr.args[0]!], instr.result!),
];

/** Whether the legalized `fn` makes the object. */
export function makesUndefinedEmulation(fn: IrFunction): boolean {
  let makes = false;
  forEachBodyInstruction(fn, (instr) => {
    makes ||= instr.kind === "intrinsic" && instr.id === "js.value.emulate_undefined";
  });
  return makes;
}

/** `emulating` into `result` where the once-evaluated `value` is the object, else `otherwise`. */
export function whereEmulating(
  b: Pick<ChainBuilders, "branch" | "fresh" | "intrinsic" | "kinds"> & { readonly program: LegalizationProgram },
  instr: IrInstr,
  value: IrValueId,
  emulating: Arm,
  otherwise: Arm,
  result: IrValueId,
  type: IrType,
): IrInstr[] {
  if (!b.program.objects.emulatesUndefined || !b.kinds.kindsOf(value).includes("function")) return otherwise(result);
  const emulates = b.fresh();
  return [
    b.intrinsic(instr, "js.value.emulates_undefined", [value], emulates),
    b.branch(emulates, emulating, otherwise, result, type),
  ];
}
