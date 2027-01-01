// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) The structs of today's facts, held against the answers: which object of the analysis each stands for, with
// its layout, which body of the facts a function object has, and what a struct says of the prototypes of its instances.
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import { type Known, only } from "../../../src/ir/analysis/object-flow/known.ts";
import type { AbstractObject } from "../../../src/ir/analysis/object-flow/objects.ts";
import type { FieldType, SealedLayout } from "../../../src/ir/analysis/object-flow/sealed-layouts.ts";
import { codeOf, type SealedCallable } from "../../../src/ir/classes/sealed-callables.ts";
import { inheritedValue, type SealedConstructor } from "../../../src/ir/classes/sealed-constructors.ts";
import type { SealedFacts } from "../../../src/ir/classes/sealed-facts.ts";
import type { Answers } from "./answers.mts";
import type { Differs } from "./both-ways.mts";

/** The facts and the answers of one compile, and where the two are noted to differ. */
export interface Comparison {
  readonly known: KnownTypes;
  readonly answers: Answers;
  readonly structs: Structs;
  /** The facts state what the answers, asked under today's decision, do not imply, or the other way round. */
  readonly differs: Differs;
  /** The answers say more of a struct than the facts do. */
  readonly saysMore: Differs;
}

export interface Structs {
  /** The object of the analysis that stands for the instances of the struct. */
  instanceOf(maker: SealedConstructor): AbstractObject | undefined;
  structOf(instance: AbstractObject): SealedConstructor | undefined;
  /** The struct whose instances have the layout, which is one of the answers. */
  ofLayout(layout: SealedLayout): SealedConstructor | undefined;
  /** The body that the facts have for direct calls of the function object. */
  callableOf(fn: AbstractObject): SealedCallable | undefined;
}

const nullableText = ({ nullable }: FieldType): string => (nullable === "never" ? "" : ` or ${nullable}`);

/** A type with all that it says: of an array its form and elements, of an instance the code and the names of each layout. */
function typeText(type: FieldType): string {
  if (type.kind === "array") return `${type.form} array of ${type.elements}${nullableText(type)}`;
  if (type.kind !== "instance") return `${type.kind}${nullableText(type)}`;
  const layouts = type.layouts.map(
    ({ name, declaration, fields }) => `${name}@${declaration.pos}(${fields.map((field) => field.name).join(", ")})`,
  );
  return `${layouts.join(" | ")}${nullableText(type)}`;
}

export const layoutText = ({ name, fields }: SealedLayout): string =>
  `${name} { ${fields.map((field) => `${field.name}${field.isInherited ? " (inherited)" : ""}: ${typeText(field.type)}`).join("; ")} }`;

/** The facts have layouts of their own: one of the answers is the same where it is of the same code and says the same of every field. */
export const sameFields = (one: SealedLayout, other: SealedLayout): boolean =>
  one.declaration === other.declaration && layoutText(one) === layoutText(other);

/** Whether the function object is the one whose code the facts call directly. */
export const isCallable = ({ origin: { at, context } }: AbstractObject, callable: SealedCallable): boolean =>
  typeof at !== "string" && codeOf(at) === callable.fn && (!callable.context || callable.context === context);

/**
 * The struct that today's facts hold the object as: it has the layout of one, and is made in the same call of a helper.
 * The answers are asked with it for what an array of references can hold (`answersOf`).
 */
export const todaysStruct =
  ({ flow }: KnownTypes, { constructors }: Pick<SealedFacts, "constructors">) =>
  (object: AbstractObject, { declaration }: SealedLayout): SealedConstructor | undefined => {
    const { context } = (flow.madeWith(object, "function") ?? object).origin;
    return constructors.find((maker) => maker.layout.declaration === declaration && maker.context === context);
  };

/**
 * The facts do not name the object of a struct: it is the one that the answers give a layout of the same declaration,
 * in the same context. `differs`: for a struct with no such object, or with two, or with other fields than the answers.
 */
export function structsOf(
  known: KnownTypes,
  facts: Pick<SealedFacts, "constructors" | "bodies">,
  answers: Answers,
  differs: Differs,
): Structs {
  const makerOf = todaysStruct(known, facts);
  const instanceOf = new Map<SealedConstructor, AbstractObject>();
  const structOf = new Map<AbstractObject, SealedConstructor>();
  const ofLayout = new Map<SealedLayout, SealedConstructor>();
  for (const object of known.flow.objects()) {
    const form = answers.layoutOf(object);
    const maker = form?.form === "fields" ? makerOf(object, form.layout) : undefined;
    if (!maker || form?.form !== "fields") continue;
    const { declaration, name } = maker.layout;
    if (instanceOf.has(maker)) differs(declaration, `two objects have the layout of the struct ${name}`);
    if (!sameFields(form.layout, maker.layout))
      differs(declaration, `the struct is ${layoutText(maker.layout)}, and by the answers ${layoutText(form.layout)}`);
    instanceOf.set(maker, object);
    structOf.set(object, maker);
    ofLayout.set(form.layout, maker);
  }
  for (const { layout } of facts.constructors.filter((maker) => !instanceOf.has(maker)))
    differs(layout.declaration, `no object has the layout of the struct ${layout.name}`);
  const bodies = [...facts.bodies.keys()];
  return {
    instanceOf: (maker) => instanceOf.get(maker),
    structOf: (instance) => structOf.get(instance),
    ofLayout: (layout) => ofLayout.get(layout),
    // A function that a helper makes for each of its calls has a body for each, and the others have one for all.
    callableOf(fn) {
      const found = bodies.filter((callable) => isCallable(fn, callable));
      return found.find(({ context }) => context) ?? found[0];
    },
  };
}

const isSame = (one: Known, other: Known): boolean =>
  (one.open === undefined) === (other.open === undefined) &&
  one.types.size === other.types.size &&
  [...one.types].every((type) => other.types.has(type));

/**
 * What a struct says of all its instances beside their fields: each value that it keeps is the one that the flow has
 * above them for good, and each of its accessors is the one that the answers find there. Whether a struct keeps a key
 * at all is compared at the accesses, where the answers are asked for its place (`todays-accesses.mts`).
 */
export function ofPrototypes(
  { known, answers, structs, differs }: Comparison,
  makers: readonly SealedConstructor[],
): void {
  for (const maker of makers) {
    const instance = structs.instanceOf(maker);
    const { declaration, name } = maker.layout;
    // A struct without an object is noted where the structs are matched.
    if (!instance) continue;
    for (const [key, kept] of maker.kept) {
      const above = inheritedValue(instance, key, known);
      if (!above || !isSame(kept, above))
        differs(declaration, `constructors: ${name} keeps another value under ${key} than its instances find above`);
    }
    for (const [key, { get, set }] of maker.accessors) {
      const [place, ...others] = answers.accessOf(only(instance), key, true).found;
      const found = others.length === 0 && place?.in === "accessor" ? place.at.onlyAccessors(key) : undefined;
      if (found?.get !== get || found?.set !== set)
        differs(declaration, `constructors: ${name} has other accessors under ${key} than the answers find`);
    }
  }
}
