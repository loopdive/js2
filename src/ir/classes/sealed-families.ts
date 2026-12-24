// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9151) Sealed constructors whose instances reach the same accesses, as BinaryConstraint's children do in
 * `this.v1`. The fields that all of them have come first in their structs, in a struct type that theirs extend. So such
 * an access reads one slot, and needs no test which constructor made the instance.
 */
import type { Field, FieldType } from "../analysis/object-flow/sealed-layouts.js";
import type { SealedConstructor } from "./sealed-constructors.js";
import type { SealedFacts } from "./sealed-facts.js";

export interface SealedFamily {
  readonly members: ReadonlySet<SealedConstructor>;
  readonly parent: SealedFamily | undefined;
  /** What the members have in common, without the fields of `parent`. */
  readonly fields: ReadonlyMap<string, Field>;
}

const isSubset = <T>(set: ReadonlySet<T>, of: ReadonlySet<T>): boolean => [...set].every((each) => of.has(each));

/** The type of a slot for values of both types, where it holds each as its own slot would. */
function joined(one: FieldType, other: FieldType): FieldType | undefined {
  const isNumeric = [one, other].every(({ kind }) => kind === "int32" || kind === "number");
  if (isNumeric && one.nullable === other.nullable)
    return { kind: one.kind === other.kind ? one.kind : "number", nullable: one.nullable } as FieldType;
  if (one.kind !== other.kind || one.nullable !== other.nullable) return undefined;
  if (one.kind === "array") return other.kind === "array" && one.elements === other.elements ? one : undefined;
  if (one.kind !== "instance" || other.kind !== "instance") return one;
  return isSubset(new Set(one.layouts), new Set(other.layouts)) && one.layouts.length === other.layouts.length
    ? one
    : undefined;
}

/** The fields of every member that `known` lacks and that one slot can hold. */
function sharedFields(
  [first, ...others]: readonly SealedConstructor[],
  known: ReadonlySet<string>,
): ReadonlyMap<string, Field> {
  const shared = new Map<string, Field>();
  for (const field of first!.layout.fields) {
    let type: FieldType | undefined = field.type;
    for (const { layout } of others) {
      const own = layout.fields.find(({ name }) => name === field.name);
      type = type && own && joined(type, own.type);
    }
    if (type && !known.has(field.name)) shared.set(field.name, { ...field, type });
  }
  return shared;
}

/** The families, a parent before its children. No two overlap unless one is in the other. */
export function sealedFamilies(facts: Pick<SealedFacts, "accesses" | "bodies">): readonly SealedFamily[] {
  const groups = new Map<string, ReadonlySet<SealedConstructor>>();
  const ids = new Map<SealedConstructor, number>();
  const idOf = (maker: SealedConstructor): number => {
    if (!ids.has(maker)) ids.set(maker, ids.size);
    return ids.get(maker)!;
  };
  for (const { accesses } of new Set([facts, ...facts.bodies.values()]))
    for (const { receivers } of accesses.values()) {
      const members = new Set(receivers);
      if (members.size > 1) groups.set([...members].map(idOf).sort().join(), members);
    }
  const families: SealedFamily[] = [];
  for (const members of [...groups.values()].sort((a, b) => b.size - a.size)) {
    const related = families.filter((family) => [...members].some((maker) => family.members.has(maker)));
    if (!related.every((family) => isSubset(members, family.members))) continue;
    const known = new Set(related.flatMap(({ fields }) => [...fields.keys()]));
    const fields = sharedFields([...members], known);
    if (fields.size > 0) families.push({ members, parent: related.at(-1), fields });
  }
  return families;
}
