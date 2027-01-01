// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What today's facts are held against the answers with: which object of the analysis stands for the instances
// of each struct, and how a layout and a function of the facts are told in the answers.
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import type { AbstractObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import type { SealedLayout } from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { codeOf, type SealedCallable } from "../../../src/ir/classes/sealed-callables.ts";
import type { SealedConstructor } from "../../../src/ir/classes/sealed-constructors.ts";
import type { SealedFacts } from "../../../src/ir/classes/sealed-facts.ts";
import type { ts } from "../../../src/ts-api.ts";
import type { Answers } from "./answers.mts";

/** The facts and the answers of one compile, and where the two are noted to differ. */
export interface Comparison {
  readonly known: KnownTypes;
  readonly answers: Answers;
  readonly structs: Structs;
  /** The facts say of a struct what the flow, or an answer that is asked with it, does not say. */
  differs(node: ts.Node, what: string): void;
  /** The answers say more of a struct than the facts do. */
  saysMore(node: ts.Node, what: string): void;
}

export interface Structs {
  /** The object of the analysis that stands for the instances of the struct. */
  instanceOf(maker: SealedConstructor): AbstractObject | undefined;
  structOf(instance: AbstractObject): SealedConstructor | undefined;
}

/** The facts have layouts of their own: one of the answers is the same where it is of the same code with the same fields. */
export const sameFields = (one: SealedLayout, other: SealedLayout): boolean =>
  one.declaration === other.declaration &&
  one.fields.length === other.fields.length &&
  one.fields.every(({ name, type }, at) => {
    const { name: otherName, type: otherType } = other.fields[at]!;
    return name === otherName && type.kind === otherType.kind && type.nullable === otherType.nullable;
  });

/** Whether the function object is the one whose code the facts call directly. */
export const isCallable = ({ origin: { at, context } }: AbstractObject, callable: SealedCallable): boolean =>
  typeof at !== "string" && codeOf(at) === callable.fn && (!callable.context || callable.context === context);

/**
 * The facts do not name the object of a struct: it is the one that the answers give the same fields, from the same
 * declaration, in the same context. `differs`: for a struct with no such object, or with two.
 */
export function structsOf(
  { flow }: KnownTypes,
  { constructors }: SealedFacts,
  answers: Answers,
  differs: Comparison["differs"],
): Structs {
  const instanceOf = new Map<SealedConstructor, AbstractObject>();
  const structOf = new Map<AbstractObject, SealedConstructor>();
  for (const object of flow.objects()) {
    const form = answers.layoutOf(object);
    const { context } = (flow.madeWith(object, "function") ?? object).origin;
    const maker =
      form?.form === "fields" &&
      constructors.find((each) => each.context === context && sameFields(each.layout, form.layout));
    if (!maker) continue;
    if (instanceOf.has(maker)) differs(maker.layout.declaration, `two objects have the fields of ${maker.layout.name}`);
    instanceOf.set(maker, object);
    structOf.set(object, maker);
  }
  for (const { layout } of constructors.filter((maker) => !instanceOf.has(maker)))
    differs(layout.declaration, `no object has the fields of the struct ${layout.name}`);
  return { instanceOf: (maker) => instanceOf.get(maker), structOf: (instance) => structOf.get(instance) };
}
