// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9513) What an instruction of the final IR says about the types of the operation that it is a part of.

import type { IrInstr } from "../core/nodes.js";

/**
 * `general`: finds out what a value is, and works for every value. `question`: checks for one type. `direct`: works for
 * one type only. `silent`: a constant, a copy, an allocation or an error, which every operation can have beside its work.
 */
export type TypeWork = "general" | "question" | "direct" | "silent";

const names = (list: string): RegExp => new RegExp(`^(?:${list})`);

const QUESTION = names(
  String.raw`js\.value\.is_|js\.object\.(?:is-|has-brand$|has-source-closure-layout$|key-path-unresolved$)`,
);
const DIRECT = names(
  String.raw`(?:math|string|async|js\.number)\.|js\.value\.(?:as_string|string_compare|try_i31_difference)$|js\.object\.(?:string-(?!primitive-index)|typed-array-(?:read-number|write-number|held-read|held-write)$|try-|own-regexp-method$|regexp-|(?:dense|steady)-number$|parse-|date-|math-random$|clock-now$|encode-|unescape$)|__fmod$`,
);
const SILENT = names(
  String.raw`js\.(?:number|boolean)\.box$|js\.extern\.is_undefined$|js\.value\.(?:undefined$|unsupported)|js\.object\.(?:create-|init-|define-data$|intrinsic$|well-known-symbol$|unheld$)|js\.closure\.(?:publish-construct|bound|argument)|__property_error:|__cjs_|__fill_`,
);
const SILENT_KINDS: ReadonlySet<IrInstr["kind"]> = new Set([
  "const",
  "string.const",
  "coerce.to_externref",
  "global.get",
  "slot.read",
  "slot.write",
  "loop.param",
  "br.label",
  "if",
  "if.stmt",
  "throw",
]);

/**
 * `isSource` tells the functions of the program, which can have the name of a helper. A function of the runtime that no
 * line above names is general, so a new one is never taken for proven.
 */
export function typeWorkOf(instr: IrInstr, isSource: (instr: IrInstr) => boolean): TypeWork {
  if (instr.kind !== "call" && instr.kind !== "intrinsic") return SILENT_KINDS.has(instr.kind) ? "silent" : "direct";
  if (isSource(instr)) return "direct";
  const name = instr.kind === "call" ? instr.target.name : instr.id;
  if (SILENT.test(name)) return "silent";
  if (QUESTION.test(name)) return "question";
  return DIRECT.test(name) ? "direct" : "general";
}
