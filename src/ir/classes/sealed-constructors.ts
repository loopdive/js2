// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The constructors whose instances can be structs. (#9117) A constructor is a function object of the analysis
 * and not its text: a helper such as `function () { return function () { … }; }` makes one with each call. (#9433) An
 * object literal stands beside them as the maker of its object.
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
import { isNullish, join, type Known, only, UNDEFINED } from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { SealedLayout, SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import { type CodeFacts, codeOf, hasPlainBody, isNothing, parentOf } from "./sealed-callables.js";

/** A constructor function or a class whose instances are structs, or (#9433) an object literal whose objects are. */
export interface SealedConstructor {
  readonly isLiteral: boolean;
  readonly layout: SealedLayout;
  /** The call of a helper that made the function, where it is told apart from the others with its text. */
  readonly context: Context | undefined;
  /** Tells apart the constructors of one text, and the literals of the program. */
  readonly ordinal: number;
  /** Whether every instance inherits from the same object. */
  readonly hasOnePrototype: boolean;
  /**
   * What every instance finds on its prototypes under keys of its accesses, always with the same value. (#9454) Or first
   * with nothing, and with the same function or other object from some moment on: the value then is that or undefined.
   */
  readonly kept: ReadonlyMap<string, Known>;
  /** (#9512) What reading a key runs, for each key under which the instances find a getter: a function with a body. */
  readonly getters: ReadonlyMap<string, AbstractObject>;
  /** (#9530) The private elements that every instance has, from its class and the parents of that. */
  readonly privateElements: ReadonlySet<ts.ClassElement>;
}

/** The constructors by what stands for their instances in the analysis. */
export class SealedConstructors {
  readonly #byInstance = new Map<AbstractObject, SealedConstructor & { readonly kept: Map<string, Known> }>();

  constructor(
    private readonly known: KnownTypes,
    layouts: Pick<SealedLayouts, "ofInstance">,
    code: CodeFacts,
    canBeStruct: (instance: AbstractObject) => boolean,
  ) {
    const { flow } = known;
    const ordinals = new Map<ts.Node | undefined, number>();
    for (const [instance, layout] of layouts.ofInstance) {
      if (!("fields" in layout) || !canBeStruct(instance)) continue;
      const isLiteral = api.isObjectLiteralExpression(layout.declaration);
      if (!isLiteral && !isPlainConstructor(instance, known, code)) continue;
      const getters = gettersOf(instance, known, code);
      if (!getters) continue;
      const text = isLiteral ? undefined : layout.declaration; // the literals are counted together
      const ordinal = ordinals.get(text) ?? 0;
      ordinals.set(text, ordinal + 1);
      const fn = flow.madeWith(instance, "function");
      const maker = {
        isLiteral,
        layout,
        context: (fn ?? instance).origin.context,
        ordinal,
        hasOnePrototype: hasOnePrototype(instance, known),
        kept: new Map<string, Known>(),
        getters,
        privateElements: new Set(hasGenericCall(instance) ? [] : classesOf(fn!)!.flatMap(privateElementsOf)),
      };
      this.#byInstance.set(instance, maker);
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
    const { kept } = this.#byInstance.get(instance)!;
    const value = kept.has(key) ? undefined : inheritedValue(instance, key, this.known);
    if (value) kept.set(key, value);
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
  return isObject;
}

/**
 * (#9512) The getters that the instances find, or undefined where one of the accessors on their prototypes is no getter
 * of a class that stays and has a body for direct calls. (#9401) Or where one of the prototypes is unknown: it can be a
 * proxy, whose traps every access under it may run.
 */
function gettersOf(
  instance: AbstractObject,
  known: KnownTypes,
  code: CodeFacts,
): ReadonlyMap<string, AbstractObject> | undefined {
  const chain = [...instance.chain()];
  if (chain.some(({ prototypes }) => prototypes.open !== undefined)) return undefined;
  const names = new Set(chain.flatMap((above) => [...above.accessorNames()]));
  const getters = new Map<string, AbstractObject>();
  for (const name of names) {
    if (instance.names()!.includes(name)) return undefined;
    const holder = settledPrototypes(instance, name)?.find((above) => above.offers(name));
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
  const maker = flow.madeWith(instance, "function");
  return (
    typeof above === "object" &&
    others.length === 0 &&
    above.origin.isOnlyOne() &&
    (maker === undefined || maker.origin.isOnlyOne())
  );
}

/** The prototypes on which every instance looks for `key`, always the same ones, which only the file's code changes and none deletes it from. */
function settledPrototypes(instance: AbstractObject, key: string): readonly AbstractObject[] | undefined {
  const [, ...above] = instance.chain();
  return instance.hasOneChain && above.every((each) => !each.isHandedOut && !each.listed && !each.isRemoved(key))
    ? above
    : undefined;
}

/** The same where no instance has its own property under `key`, and no accessor runs. */
const prototypesWith = (instance: AbstractObject, key: string): readonly AbstractObject[] | undefined =>
  instance.names()!.includes(key) || instance.runsCode(key) ? undefined : settledPrototypes(instance, key);

/** Whether every instance finds one value under `key` on its prototypes, which was there before the first instance. */
export const keepsInherited = (instance: AbstractObject, key: string): boolean =>
  prototypesWith(instance, key)?.every((each) => !each.offers(key) || each.lastStore(key) < instance.born) === true;

/** What every instance finds under a key that is kept, or undefined where it is not. */
function inheritedValue(instance: AbstractObject, key: string, known: KnownTypes): Known | undefined {
  if (keepsInherited(instance, key)) return valueWhenBorn(instance, key, known);
  const later = valueFromLater(instance, key);
  return later && join(only(later), UNDEFINED);
}

/** (#9454) The one object that instances find under `key` on their prototypes once it is stored, and undefined before. */
function valueFromLater(instance: AbstractObject, key: string): AbstractObject | undefined {
  const [holder, ...others] = prototypesWith(instance, key)?.filter((each) => each.offers(key)) ?? [];
  return others.length === 0 ? holder?.onlyStoredObject(key) : undefined;
}
