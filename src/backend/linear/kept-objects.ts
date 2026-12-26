// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9441, ADR-0017) Whether a call of the host can leave an object behind that a later call sees. An object stays when a
// global refers to it, or an object that was there before the call. So a program keeps nothing if no function that the
// host can call writes a reference into a global, or into an object of a type that can be there before a call. What such
// a call allocates dies with it, and nobody has to look for what is still in use.

import { readsThrownValue } from "../../shared/contracts/thrown-value-abi.js";
import { walkInstructionDag } from "../../wasm/model/instruction-walk.js";
import type { ValType } from "../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
import type { CallGraph } from "./call-graph.js";
import type { DeclaredTypes } from "./declared-types.js";

/** An instruction that puts references somewhere. */
interface Store {
  /** The type of the object that gets them; undefined for a global. */
  readonly into: number | undefined;
  /** The object is new: nothing but its fields is written. */
  readonly creates: boolean;
  readonly references: readonly ValType[];
}

export function keepsObjects(
  program: PhysicalModuleStorage<NeutralInstr>,
  types: DeclaredTypes,
  calls: CallGraph,
): boolean {
  const stores = program.functions.map(({ body }) => storesIn(body, program, types));
  const old = typesBeforeCall(program, types, stores.flat());
  const stays = ({ into, creates }: Store): boolean =>
    into === undefined || (!creates && old.some((type) => types.isSubtype(type, into)));
  const reaching = calls.reaching(stores.flatMap((each, index) => (each.some(stays) ? [index] : [])));
  const reachedBy = (functions: ReadonlySet<number>, exports: typeof program.exports): boolean =>
    exports.some(({ desc }) => desc.kind === "func" && functions.has(physicalFunctionIndex(program, desc.index)));
  // Where no call throws, nothing calls the readers of what one threw.
  const calledOnly = program.exports.filter(({ name }) => !readsThrownValue(name));
  const throwing = calls.reaching(program.functions.flatMap(({ body }, index) => (hasThrow(body) ? [index] : [])));
  return reachedBy(reaching, reachedBy(throwing, calledOnly) ? program.exports : calledOnly);
}

function hasThrow(code: readonly NeutralInstr[]): boolean {
  let found = false;
  walkInstructionDag(code, (instr) => {
    found ||= instr.op === "throw";
  });
  return found;
}

function storesIn(
  code: readonly NeutralInstr[],
  program: PhysicalModuleStorage<NeutralInstr>,
  types: DeclaredTypes,
): readonly Store[] {
  const stores: Store[] = [];
  const add = (into: number | undefined, values: readonly ValType[], creates = false): void => {
    const references = values.filter((type) => types.isReference(type));
    if (references.length) stores.push({ into, creates, references });
  };
  walkInstructionDag(code, (instr) => {
    switch (instr.op) {
      case "global.set":
        return add(undefined, [program.globals[instr.index]!.type]);
      case "record.set":
        return add(instr.type, [types.record(instr.type).fields[instr.field]!.type]);
      case "sequence.set":
      case "sequence.fill":
        return add(instr.type, [types.sequence(instr.type).element]);
      case "sequence.copy":
        return add(instr.to, [types.sequence(instr.to).element]);
      case "record.new":
      case "sequence.new":
      case "sequence.new_default":
      case "sequence.new_fixed":
        return add(instr.type, referencesOf(instr.type, types), true);
    }
  });
  return stores;
}

/** The types of the objects that can be there before a call. */
function typesBeforeCall(
  program: PhysicalModuleStorage<NeutralInstr>,
  types: DeclaredTypes,
  stores: readonly Store[],
): readonly number[] {
  /** What the initializers of the globals make. These objects refer to each other only, until a function changes them. */
  const initial = new Set<number>();
  for (const { init } of program.globals)
    walkInstructionDag(init, (instr) => {
      if (instr.op === "record.new" || instr.op.startsWith("sequence.new"))
        initial.add((instr as { type: number }).type);
    });
  /** What functions make. */
  const made = new Set<number>();
  const referTo = (references: readonly ValType[]): void => {
    for (const type of references) {
      const declared = type.kind === "ref" || type.kind === "ref_null" ? type.typeIdx : -1;
      for (const object of types.objects()) if (declared < 0 || types.isSubtype(object, declared)) made.add(object);
    }
  };
  for (const { into, creates, references } of stores)
    if (into === undefined || (!creates && [...initial].some((type) => types.isSubtype(type, into))))
      referTo(references);
  // A set hands out what is added while it is walked.
  for (const type of made)
    for (const { into, references } of stores)
      if (into !== undefined && types.isSubtype(type, into)) referTo(references);
  return [...initial, ...made];
}

/** What an object of `type` can refer to. */
function referencesOf(type: number, types: DeclaredTypes): readonly ValType[] {
  const definition = types.definition(type);
  if (definition.kind === "struct") return definition.fields.map((field) => field.type);
  return definition.kind === "array" ? [definition.element] : [];
}
