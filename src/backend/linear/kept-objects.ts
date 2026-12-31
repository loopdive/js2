// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9441, ADR-0017) Whether a call of the host can leave an object behind that a later call sees. An object stays when a
// global refers to it, or an object that was there before the call. So a program keeps nothing if no function that the
// host can call writes a reference into a global, or into an object of a type that can be there before a call. What such
// a call allocates dies with it, and nobody has to look for what is still in use.

import { readsThrownValue } from "../../shared/contracts/thrown-value-abi.js";
import type { ValType } from "../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../wasm/physical/validate-module.js";
import type { CallGraph, FunctionSet } from "./call-graph.js";
import { type CodeFacts, factsOf } from "./code-facts.js";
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
  const stores = program.functions.map(({ body }) => storesOf(factsOf(body), program, types));
  const old = typesBeforeCall(program, types, stores.flat());
  const changesOld = new Set(types.objects().filter((into) => old.some((type) => types.isSubtype(type, into))));
  const stays = ({ into, creates }: Store): boolean => into === undefined || (!creates && changesOld.has(into));
  const reaching = calls.reaching(stores.flatMap((each, index) => (each.some(stays) ? [index] : [])));
  const reachedBy = (functions: FunctionSet, exports: typeof program.exports): boolean =>
    exports.some(({ desc }) => desc.kind === "func" && functions.has(physicalFunctionIndex(program, desc.index)));
  // Where no call throws, nothing calls the readers of what one threw.
  const calledOnly = program.exports.filter(({ name }) => !readsThrownValue(name));
  const throwing = calls.reachingWhere(({ throws }) => throws);
  return reachedBy(reaching, reachedBy(throwing, calledOnly) ? program.exports : calledOnly);
}

export function storesOf(
  facts: CodeFacts,
  program: PhysicalModuleStorage<NeutralInstr>,
  types: DeclaredTypes,
): readonly Store[] {
  const store = (into: number | undefined, values: readonly ValType[], creates = false): Store[] => {
    const references = values.filter((type) => types.isReference(type));
    return references.length ? [{ into, creates, references }] : [];
  };
  return [
    ...[...facts.writtenGlobals].flatMap((index) => store(undefined, [program.globals[index]!.type])),
    ...facts.writtenFields.flatMap(({ type, field }) => store(type, [types.record(type).fields[field]!.type])),
    ...[...facts.writtenSequences].flatMap((type) => store(type, [types.sequence(type).element])),
    ...[...facts.newRecords, ...facts.newSequences].flatMap((type) => store(type, referencesOf(type, types), true)),
  ];
}

/** Stands for the type of a reference that can be to any object. */
const ANY_OBJECT = -1;
const declaredType = (type: ValType): number =>
  type.kind === "ref" || type.kind === "ref_null" ? Math.max(type.typeIdx, ANY_OBJECT) : ANY_OBJECT;

/** The types of the objects that can be there before a call. */
function typesBeforeCall(
  program: PhysicalModuleStorage<NeutralInstr>,
  types: DeclaredTypes,
  stores: readonly Store[],
): readonly number[] {
  /** What the initializers of the globals make. These objects refer to each other only, until a function changes them. */
  const initial = new Set<number>();
  for (const { init } of program.globals) {
    const { newRecords, newSequences } = factsOf(init);
    for (const type of [...newRecords, ...newSequences]) initial.add(type);
  }
  /** What functions make. */
  const made = new Set<number>();
  /** The declared types of the references that are looked at already: a large program repeats few of them many times. */
  const referred = new Set<number>();
  const referTo = (references: Iterable<number>): void => {
    for (const declared of references) {
      if (referred.has(declared)) continue;
      referred.add(declared);
      for (const object of types.objects())
        if (declared === ANY_OBJECT || types.isSubtype(object, declared)) made.add(object);
    }
  };
  /** The declared types of what is written into objects of each type. */
  const written = new Map<number, Set<number>>();
  for (const { into, creates, references } of stores) {
    const declared = references.map(declaredType);
    if (into === undefined || (!creates && [...initial].some((type) => types.isSubtype(type, into)))) referTo(declared);
    if (into === undefined) continue;
    const known = written.get(into);
    if (known) for (const type of declared) known.add(type);
    else written.set(into, new Set(declared));
  }
  // A set hands out what is added while it is walked.
  for (const type of made)
    for (const [into, references] of written) if (types.isSubtype(type, into)) referTo(references);
  return [...initial, ...made];
}

/** What an object of `type` can refer to. */
function referencesOf(type: number, types: DeclaredTypes): readonly ValType[] {
  const definition = types.definition(type);
  if (definition.kind === "struct") return definition.fields.map((field) => field.type);
  return definition.kind === "array" ? [definition.element] : [];
}
