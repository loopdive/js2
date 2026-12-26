// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The constructors whose instances can be structs. (#9117) A constructor is a function object of the analysis
 * and not its text: a helper such as `function () { return function () { … }; }` makes one with each call.
 */
import type { ts } from "../../ts-api.js";
import {
  classHeritage,
  placementOf,
  type PrivateElementDeclaration,
  privateElements,
} from "../../shared/class-syntax.js";
import { ts as api } from "../../ts-api.js";
import type { Context } from "../analysis/object-flow/contexts.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish, type Known, only } from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { SealedLayout, SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import { type CodeFacts, codeOf, hasPlainBody, isNothing, parentOf } from "./sealed-callables.js";

/** A constructor function whose instances are structs. */
export interface SealedConstructor {
  readonly layout: SealedLayout;
  /** The call of a helper that made the function, where it is told apart from the others with its text. */
  readonly context: Context | undefined;
  /** The same as a number. */
  readonly ordinal: number;
  /** Whether every instance inherits from the same object. */
  readonly hasOnePrototype: boolean;
  /** Keys of its accesses that every instance finds on its prototypes, always with the same value. */
  readonly keptKeys: ReadonlySet<string>;
  /** (#9512) What reading a key runs, for each key under which the instances find a getter: a function with a body. */
  readonly getters: ReadonlyMap<string, AbstractObject>;
  /** (#9530) The private elements that every instance has, from its class and the parents of that. */
  readonly privateElements: ReadonlySet<ts.ClassElement>;
}

/** The constructors by what stands for their instances in the analysis. */
export class SealedConstructors {
  readonly #byInstance = new Map<AbstractObject, SealedConstructor & { readonly keptKeys: Set<string> }>();
  readonly #instances = new Map<SealedConstructor, AbstractObject>();

  constructor(
    private readonly known: KnownTypes,
    layouts: Pick<SealedLayouts, "ofInstance">,
    code: CodeFacts,
    canBeStruct: (instance: AbstractObject) => boolean,
  ) {
    const { flow } = known;
    const ordinals = new Map<unknown, number>();
    for (const [instance, layout] of layouts.ofInstance) {
      if (!("fields" in layout) || !canBeStruct(instance) || !isPlainConstructor(instance, known, code)) continue;
      const getters = gettersOf(instance, known, code);
      if (!getters) continue;
      const ordinal = ordinals.get(layout.declaration) ?? 0;
      ordinals.set(layout.declaration, ordinal + 1);
      const fn = flow.madeWith(instance, "function")!;
      const maker = {
        layout,
        context: fn.origin.context,
        ordinal,
        hasOnePrototype: hasOnePrototype(instance, known),
        keptKeys: new Set<string>(),
        getters,
        privateElements: new Set(hasGenericCall(instance) ? [] : classesOf(fn)!.flatMap(privateElementsOf)),
      };
      this.#byInstance.set(instance, maker);
      this.#instances.set(maker, instance);
    }
  }

  get all(): readonly SealedConstructor[] {
    return [...this.#byInstance.values()];
  }

  of(instance: AbstractObject): SealedConstructor | undefined {
    return this.#byInstance.get(instance);
  }

  /** Notes that an access reaches `key` on the instances. */
  reach(instance: AbstractObject, key: string): void {
    if (keepsInherited(instance, key)) this.#byInstance.get(instance)!.keptKeys.add(key);
  }

  /** What every instance finds under one of the `keptKeys`, which is there when the first one is made. */
  keptValue(maker: SealedConstructor, key: string): Known {
    return valueWhenBorn(this.#instances.get(maker)!, key, this.known);
  }
}

/** What the first instance finds under `key` when it is made. */
export const valueWhenBorn = (instance: AbstractObject, key: string, { flow }: KnownTypes): Known =>
  flow.clock.at(instance.born, () => flow.read(only(instance), key, instance.origin.at as ts.Node));

/** Whether the value is this object where it is one at all: `new` on undefined or null throws. */
export const isOnly = ({ types, open }: Known, object: AbstractObject | undefined): boolean =>
  !open && object !== undefined && types.has(object) && [...types].every((type) => type === object || isNullish(type));

/** A function or a class that only `new` runs as a constructor. */
function isPlainConstructor(instance: AbstractObject, known: KnownTypes, code: CodeFacts): boolean {
  const { flow } = known;
  const { at } = instance.origin;
  const maker = flow.madeWith(instance, "function");
  if (typeof at === "string" || !maker) return false;
  if (hasGenericCall(instance) ? !isFunction(at) : !isPlainClass(maker, instance, known, code)) return false;
  // `Reflect.construct` and others that get the function can make objects with it.
  if (maker.listed) return false;
  const given = flow.read(only(maker), "prototype", at);
  const isObject = !given.open && [...given.types].every((type) => typeof type !== "string");
  // (#9401) A prototype that the analysis does not know can be a proxy, whose traps every access under it may run.
  return isObject && [...instance.chain()].every((above) => above.prototypes.open === undefined);
}

/**
 * (#9512) The getters that the instances find, or undefined where one of the accessors on their prototypes is no getter
 * of a class that stays and has a body for direct calls.
 */
function gettersOf(
  instance: AbstractObject,
  known: KnownTypes,
  code: CodeFacts,
): ReadonlyMap<string, AbstractObject> | undefined {
  const names = new Set([...instance.chain()].flatMap((above) => [...above.accessorNames()]));
  const getters = new Map<string, AbstractObject>();
  for (const name of names) {
    if (instance.names()!.includes(name)) return undefined;
    const holder = settledPrototypes(instance)?.find((above) => above.offers(name));
    const getter = holder?.onlyGetter(name);
    if (!holder || !getter || !isMemberOf(holder, getter, known) || !hasPlainBody(getter, known, code))
      return undefined;
    getters.set(name, getter);
  }
  return getters;
}

/** Whether the prototype has had the getter from the definition of its class on. */
function isMemberOf(prototype: AbstractObject, { origin: { at } }: AbstractObject, { flow }: KnownTypes): boolean {
  return (
    typeof at !== "string" && api.isGetAccessorDeclaration(at) && flow.madeAt(at.parent, "prototype") === prototype
  );
}

const isFunction = (at: ts.Node): boolean => api.isFunctionDeclaration(at) || api.isFunctionExpression(at);

/** (#9150) Whether `new` can run the constructor as a call. That of a class throws, so it needs a body for direct ones. */
export const hasGenericCall = ({ origin }: AbstractObject): boolean => !api.isClassLike(origin.at as ts.Node);

/** The class and its parents, or undefined where the file does not show all of them. */
function classesOf(maker: AbstractObject): readonly AbstractObject[] | undefined {
  if (classHeritage(maker.origin.at as ts.ClassLikeDeclaration) === undefined) return [maker];
  const parent = parentOf(maker);
  const above = parent && classesOf(parent);
  return above && [maker, ...above];
}

/** Whether `new` of the class only makes the object and runs constructors on it that can take direct calls. */
function isPlainClass(maker: AbstractObject, instance: AbstractObject, known: KnownTypes, code: CodeFacts): boolean {
  const classes = classesOf(maker) ?? [];
  const isPlain = (each: AbstractObject): boolean => {
    const fn = codeOf(each.origin.at as ts.ClassLikeDeclaration);
    const givesNothing = api.isClassLike(fn) || isNothing(known.declared(fn as ts.ConstructorDeclaration));
    return givesNothing && hasPlainBody(each, known, code);
  };
  const elements = classes.flatMap(privateElementsOf);
  // The analysis does not tell two private names with one text apart.
  const areApart = new Set(elements.map(({ name }) => name.text)).size === elements.length;
  const areFixed = elements.every((element) => code.privateNames.isFixedIn(instance, element));
  return classes.length > 0 && classes.every(isPlain) && areApart && areFixed;
}

const privateElementsOf = ({ origin }: AbstractObject): readonly PrivateElementDeclaration[] =>
  privateElements(origin.at as ts.ClassLikeDeclaration).filter((element) => placementOf(element) === "instance");

/** Whether every object of the constructor inherits from the same one. */
function hasOnePrototype(instance: AbstractObject, { flow }: KnownTypes): boolean {
  const [above, ...others] = instance.prototypes.types;
  return (
    typeof above === "object" &&
    others.length === 0 &&
    above.origin.isOnlyOne() &&
    flow.madeWith(instance, "function")!.origin.isOnlyOne()
  );
}

/** Whether every instance finds one value under `key` on its prototypes, which was there before the first instance. */
export function keepsInherited(instance: AbstractObject, key: string): boolean {
  if (instance.names()!.includes(key) || instance.runsCode(key)) return false;
  const isThere = (above: AbstractObject): boolean => !above.offers(key) || above.lastStore(key) < instance.born;
  return settledPrototypes(instance)?.every(isThere) === true;
}

/** What every instance inherits from, the closest first, where it is the same for all and only the file's code changes it. */
function settledPrototypes(instance: AbstractObject): readonly AbstractObject[] | undefined {
  const chain = [...instance.chain()];
  const isOneChain = chain.every(({ prototypes }) => prototypes.types.size <= 1 && !prototypes.open);
  const above = chain.filter((object) => object !== instance);
  return isOneChain && above.every(({ isHandedOut, listed }) => !isHandedOut && !listed) ? above : undefined;
}
