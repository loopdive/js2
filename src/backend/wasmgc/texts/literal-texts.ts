// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8853) The strings among the globals of a finished module that are worth moving to a data segment.

import { opNumber } from "../../../wasm/physical/operation-numbers.js";
import type { Packed } from "../../../wasm/physical/packed-code.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { LoweredInstr } from "../../../wasm/model/neutral-instructions.js";
import type { GlobalDef } from "../../../wasm/model/module-records.js";
import { neutralToGc } from "../../../wasm/physical/neutral-to-gc.js";
import { indexPhysicalTypes, type PhysicalTypeTable } from "../../../wasm/physical/type-layout.js";
import { importCount } from "../../../wasm/physical/validate-module.js";
import type { StringForm } from "./text-reader.js";

/** How code uses a text: as the source text of a function, which nothing reads there, as the message of an error, or else. */
export type TextUse = "kept" | "message" | "read";
/**
 * The shortest text that moves, by its uses. A shorter one takes about as many bytes to find as it saves. Code reads a
 * constant faster than it asks for a stored text, so one that code reads has to save more, but (#10258) for the message of
 * an error, which takes far longer to make.
 */
const SHORTEST: Readonly<Record<TextUse, number>> = { kept: 65, message: 33, read: 257 };
/** The code that reads stored texts takes about as many bytes as fewer characters save. */
const FEWEST_UNITS = 512;

const GLOBAL_GET = opNumber("global.get");

export type PackedProgram = Packed<PhysicalModuleStorage<LoweredInstr>>;

/** What becomes of the text that a row pushes. */
export type UseOfText = (row: number, end: number) => TextUse;

export interface LiteralText {
  readonly text: string;
  readonly form: StringForm;
}

/** The globals whose string can move, by index. All of them make their strings alike. */
export function literalTexts(module: PackedProgram, useOf: UseOfText): ReadonlyMap<number, LiteralText> {
  const literals = new Map<number, LiteralText>();
  const first = importCount(module, "global");
  for (const [index, global] of module.globals.entries()) {
    const literal = literalOf(global);
    if (literal) literals.set(first + index, literal);
  }
  if (!literals.size) return literals;
  // Only the last argument of a pending source descriptor can keep the stored text. Check every other use.
  const types = indexPhysicalTypes(module.types);
  for (const global of module.globals) {
    const { init } = global;
    const uses = keepsPendingSource(global, types) ? init.slice(0, -2) : init;
    walkInstructionDag(uses, (instr) => void (instr.op === "global.get" && literals.delete(instr.index)));
  }
  for (const { desc } of module.exports) if (desc.kind === "global") literals.delete(desc.index);
  const shortest = shortestStored(module, useOf);
  for (const [index, { text }] of literals)
    if (text.length < (shortest.get(index) ?? SHORTEST.kept)) literals.delete(index);

  const [shape] = [...literals.values()].map(formKey);
  let units = 0;
  for (const [index, literal] of literals)
    if (formKey(literal) === shape) units += literal.text.length;
    else literals.delete(index);
  return units < FEWEST_UNITS ? new Map() : literals;
}

/** The flat, one-instruction-per-field initializer built by sharedFunctionMetadata. */
function keepsPendingSource({ mutable, type, init }: GlobalDef<LoweredInstr>, types: PhysicalTypeTable): boolean {
  const [make] = neutralToGc(init.slice(-1));
  if (mutable || type.kind !== "ref" || make?.op !== "struct.new" || make.typeIdx !== type.typeIdx) return false;
  if (init.at(-2)?.op !== "global.get") return false;
  const record = types.entries[type.typeIdx]?.definition;
  if (record?.kind !== "struct" || init.length !== record.fields.length + 1) return false;
  const last = record.fields.at(-1);
  if (!last?.keepsSourceText || last.mutable || (last.type.kind !== "eqref" && last.type.kind !== "anyref"))
    return false;
  for (let i = 0; i < init.length - 2; i++) {
    const { op } = init[i]!;
    if (op !== "global.get" && op !== "i32.const" && op !== "f64.const") return false;
  }
  return true;
}

const formKey = ({ form }: LiteralText): string => JSON.stringify(form);

/** How long the text of a global has to be, for each global that code uses. */
function shortestStored({ code }: PackedProgram, useOf: UseOfText): ReadonlyMap<number, number> {
  const shortest = new Map<number, number>();
  for (let list = 0; list < code.lists; list++) {
    const end = code.end(list);
    for (let row = code.start(list); row < end; row++) {
      if (code.op[row] !== GLOBAL_GET) continue;
      const index = code.first[row]!;
      shortest.set(index, Math.max(shortest.get(index) ?? 0, SHORTEST[useOf(row, end)]));
    }
  }
  return shortest;
}

/** The initial value of a string's global: its length, offset, characters, the array of them, its hash, and the rest. */
function literalOf({ init, mutable, type }: GlobalDef<LoweredInstr>): LiteralText | undefined {
  const [length, offset] = init;
  if (mutable || (type.kind !== "ref" && type.kind !== "ref_null")) return undefined;
  if (length?.op !== "i32.const" || length.value < SHORTEST.message) return undefined;
  const [array, hash, ...end] = neutralToGc(init.slice(2 + length.value));
  if (offset?.op !== "i32.const" || offset.value !== 0 || hash?.op !== "i32.const") return undefined;
  if (array?.op !== "array.new_fixed" || array.length !== length.value) return undefined;
  const units = init.slice(2, 2 + length.value).map((instr) => (instr.op === "i32.const" ? instr.value : -1));
  if (units.some((unit) => unit < 0)) return undefined;
  return {
    text: units.map((unit) => String.fromCharCode(unit)).join(""),
    form: { string: type.typeIdx, characters: array.typeIdx, end },
  };
}
