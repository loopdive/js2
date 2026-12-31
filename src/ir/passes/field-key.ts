// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10573) Own names of an unexposed record are precisely its full data definitions. */
import { isView } from "../core/node-questions.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { PackedFunction } from "../packed/packed-function.js";
import { literalUses, type RecordFacts } from "./record-facts.js";
import { intrinsicOf, PackedNewValues } from "./new-values.js";

export interface FieldKey {
  readonly kind: "owns";
  readonly names: readonly string[];
  readonly choice?: { readonly index: IrValueId; readonly valid: IrValueId };
}

/** Follow views in both directions. An index read is safe only while every alias is read-only and local. */
function fixedNames(facts: RecordFacts, vec: IrValueId): string[] | undefined {
  const { packed } = facts;
  let row = facts.definition(vec);
  while (isView(packed.sources[row])) row = facts.definition(packed.operandOf(row, 0));
  if (packed.sources[row]?.kind !== "vec.new_fixed" || packed.useCount[row]! > 32) return;
  const { holders, uses } = literalUses(row, facts, true);
  if (facts.leaves(holders)) return;
  for (const use of uses) {
    const instr = packed.sources[use]!;
    if ((instr.kind !== "vec.len" && instr.kind !== "vec.get") || !holders.has(packed.operandOf(use, 0))) return;
  }
  const names: string[] = [];
  for (let i = 0; i < packed.useCount[row]!; ++i) {
    const name = facts.stringOf(packed.operandOf(row, i));
    if (name === undefined) return;
    names.push(name);
  }
  return names;
}

/** A checked vector read yields a null sentinel on a miss, then converts it to JS undefined. */
export function fieldKey(facts: RecordFacts, key: IrValueId): FieldKey | undefined {
  const name = facts.stringOf(key);
  if (name !== undefined) return { kind: "owns", names: [name] };
  const { packed, places } = facts;
  const outer = facts.unboxed(key);
  if (packed.sources[outer]?.kind !== "if") return;
  const test = facts.definition(packed.operandOf(outer, 0));
  const tested = packed.sources[test];
  const missing = packed.sources[facts.definition(packed.operandOf(outer, 1))];
  const value = packed.operandOf(outer, 2);
  if (
    tested?.kind !== "unary" ||
    tested.op !== "ref.is_null" ||
    packed.operandOf(test, 0) !== value ||
    missing?.kind !== "intrinsic" ||
    missing.id !== "js.value.undefined"
  )
    return;
  const guard = facts.definition(value);
  if (packed.sources[guard]?.kind !== "if") return;
  const read = facts.unboxed(packed.operandOf(guard, 1));
  const get = packed.sources[read];
  const nil = packed.sources[facts.definition(packed.operandOf(guard, 2))];
  if (nil?.kind !== "const" || nil.value.kind !== "null" || get?.kind !== "vec.get" || !get.inBounds) return;
  const index = packed.operandOf(read, 1);
  // Only reuse values available outside the successful arm.
  if (places.buffer[facts.definition(index)] !== places.buffer[guard] || places.around[read] !== guard) return;
  const names = fixedNames(facts, packed.operandOf(read, 0));
  if (names) return { kind: "owns", names, choice: { index, valid: packed.operandOf(guard, 0) } };
}

/** The index selects a bit. Retain the original validity condition, including fractional and negative indices. */
export function fieldAnswer(
  packed: PackedFunction,
  source: IrInstr,
  key: FieldKey,
  fields: ReadonlyMap<string, number>,
) {
  const values = new PackedNewValues(packed);
  const out: IrInstr[] = [];
  const word = (value: number) => values.constantWord(value, source, out);
  const bits = key.names.reduce((bits, name, i) => (fields.has(name) ? bits | (1 << i) : bits), 0);
  let result = word(bits);
  if (key.choice) {
    const { index, valid } = key.choice;
    const shifted = values.word({ kind: "binary", op: "js.shr_u", lhs: result, rhs: index }, source, out);
    const member = values.word({ kind: "binary", op: "js.bitand", lhs: shifted, rhs: word(1) }, source, out);
    result = values.word(
      { kind: "select", condition: valid, whenTrue: member, whenFalse: word(+fields.has("undefined")) },
      source,
      out,
    );
  }
  out.push(intrinsicOf("js.boolean.box", result, source.result!, source));
  return out;
}
