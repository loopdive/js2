// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8853) The strings among the globals of a finished module that are worth moving to a data segment.

import { createHashedStringShape } from "../../../runtime/wasmgc/values/string-layouts.js";
import { opNumber } from "../../../wasm/physical/operation-numbers.js";
import type { Packed } from "../../../wasm/physical/packed-code.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { LoweredInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FieldDef, GlobalDef } from "../../../wasm/model/module-records.js";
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
const HASHED_FIELDS = createHashedStringShape(undefined, undefined).fields.length;

/** One instruction per field, including the array constructor, then the struct constructor.
 * Keep short texts and other representations inline when writing startup objects. */
export function literalLength(init: readonly LoweredInstr[], use: TextUse): number | undefined {
  const [length, offset] = init;
  if (length?.op !== "i32.const" || length.value < SHORTEST[use] || offset?.op !== "i32.const" || offset.value !== 0)
    return;
  if (init.length === length.value + HASHED_FIELDS + 1) return length.value;
}

export type PackedProgram = Packed<PhysicalModuleStorage<LoweredInstr>>;

/** What becomes of the text that a row pushes. */
export type UseOfText = (row: number, end: number) => TextUse;

export interface LiteralText {
  readonly text: string;
  readonly form: StringForm;
}

/** The globals whose string can move, by index. All of them make their strings alike. */
export function literalTexts(
  module: PackedProgram,
  useOf: UseOfText,
  form?: StringForm,
): ReadonlyMap<number, LiteralText> {
  const literals = new Map<number, LiteralText>();
  const first = importCount(module, "global");
  const types = indexPhysicalTypes(module.types);
  for (const [index, global] of module.globals.entries()) {
    const literal = literalOf(global, types);
    if (literal) literals.set(first + index, literal);
  }
  if (!literals.size) return literals;
  // Only the last argument of a pending source descriptor can keep the stored text. Check every other use.
  for (const global of module.globals) {
    const { init } = global;
    const uses = keepsPendingSource(global, types) ? init.slice(0, -2) : init;
    walkInstructionDag(uses, (instr) => void (instr.op === "global.get" && literals.delete(instr.index)));
  }
  for (const { desc } of module.exports) if (desc.kind === "global") literals.delete(desc.index);
  const shortest = shortestStored(module, useOf);
  let shape = JSON.stringify(form);
  let units = 0;
  for (const [index, { text, form }] of literals) {
    if (text.length >= (shortest.get(index) ?? SHORTEST.kept)) {
      const key = JSON.stringify(form);
      shape ??= key;
      if (shape === key) {
        units += text.length;
        continue;
      }
    }
    literals.delete(index);
  }
  return units < FEWEST_UNITS ? new Map() : literals;
}

/** The last field consumes the preceding global.get. Earlier fields may themselves
 * construct objects after startup evaluation. Their uses are checked separately. */
function keepsPendingSource({ mutable, type, init }: GlobalDef<LoweredInstr>, types: PhysicalTypeTable): boolean {
  const [make] = neutralToGc(init.slice(-1));
  if (mutable || type.kind !== "ref" || make?.op !== "struct.new" || make.typeIdx !== type.typeIdx) return false;
  if (init.at(-2)?.op !== "global.get") return false;
  const record = types.entries[type.typeIdx]?.definition;
  const last = record?.kind === "struct" ? record.fields.at(-1) : undefined;
  return !!last && pendingSourceField(last);
}

/** Only the final field of an immutable pending source descriptor can hold an unread text. */
export function pendingSourceField(last: FieldDef): boolean {
  return !!last.keepsSourceText && !last.mutable && (last.type.kind === "eqref" || last.type.kind === "anyref");
}

/** How long the text of a global has to be, for each global that code uses. */
function shortestStored({ code }: PackedProgram, useOf: UseOfText): ReadonlyMap<number, number> {
  const shortest = new Map<number, number>();
  for (let list = 0; list < code.lists; list++) {
    const end = code.end(list);
    for (let row = code.start(list); row < end; row++) {
      if (code.op[row] !== GLOBAL_GET) continue;
      const index = code.word(row, 0);
      shortest.set(index, Math.max(shortest.get(index) ?? 0, SHORTEST[useOf(row, end)]));
    }
  }
  return shortest;
}

/** A tail also has length, offset and data, but its fourth field counts used units. Only
 * the hashed subtype of a flat string has the literal's hash and cache fields. */
export function hashedLayout(types: PhysicalTypeTable, string: number, data: number): boolean {
  const array = types.entries[data]?.definition;
  if (array?.kind !== "array" || array.role !== "string-data" || array.element.kind !== "i16" || !array.mutable)
    return false;
  const record = types.entries[string]?.definition;
  if (record?.kind !== "struct" || record.fields.length !== HASHED_FIELDS) return false;
  if (record.fields[3]!.type.kind !== "i32" || record.fields[4]!.type.kind !== "i32") return false;
  if (!record.fields.slice(5).every(({ type }) => type.kind === "eqref" || type.kind === "anyref")) return false;
  const base = types.entries[record.superTypeIdx ?? -1]?.definition;
  return base?.kind === "struct" && base.role === "flat-string";
}

/** Snapshot globals may declare a base type and still construct the same hashed subtype. */
function literalOf(
  { init, mutable, type }: GlobalDef<LoweredInstr>,
  types: PhysicalTypeTable,
): LiteralText | undefined {
  if (mutable || (type.kind !== "ref" && type.kind !== "ref_null")) return;
  const length = literalLength(init, "message");
  if (length === undefined) return;
  const [array, hash, ...end] = neutralToGc(init.slice(2 + length));
  const make = end.at(-1);
  if (array?.op !== "array.new_fixed" || array.length !== length || hash?.op !== "i32.const") return;
  if (make?.op !== "struct.new" || !hashedLayout(types, make.typeIdx, array.typeIdx)) return;
  if (end[0]?.op !== "i32.const" || end.slice(1, -1).some(({ op }) => op !== "ref.null" && op !== "ref.null.eq"))
    return;
  const units = init.slice(2, 2 + length).map((instr) => (instr.op === "i32.const" ? instr.value : -1));
  if (units.some((unit) => unit < 0)) return;
  return {
    text: String.fromCharCode(...units),
    form: { string: make.typeIdx, characters: array.typeIdx, end },
  };
}
