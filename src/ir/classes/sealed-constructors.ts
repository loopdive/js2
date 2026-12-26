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
import type { AbstractObject, OnlyAccessors } from "../analysis/object-flow/objects.js";
import {
  accessorsAbove,
  fieldNames,
  type SealedLayout,
  type SealedLayouts,
  settledPrototypes,
} from "../analysis/object-flow/sealed-layouts.js";
import { elementOf } from "./sealed-private-names.js";
import { type CodeFacts, codeOf, hasNoCode, hasPlainBody, isNothing, parentOf } from "./sealed-callables.js";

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
  /** (#9512) What reading and storing a key run, for each key under which the instances find accessors: functions with bodies. */
  readonly accessors: ReadonlyMap<string, OnlyAccessors>;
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
      if (isLiteral ? inheritsCode(instance) : !isPlainConstructor(instance, known, code)) continue;
      const accessors = isLiteral ? NO_ACCESSORS : accessorsOf(instance, known, code);
      if (!accessors) continue;
      const text = isLiteral ? undefined : layout.declaration; // the literals are counted together
      const ordinal = ordinals.get(text) ?? 0;
      ordinals.set(text, ordinal + 1);
      const fn = flow.madeWith(instance, "function");
      const classes = fn && !hasGenericCall(instance) ? classesOf(fn)! : [];
      const maker = {
        isLiteral,
        layout,
        context: (fn ?? instance).origin.context,
        ordinal,
        hasOnePrototype: hasOnePrototype(instance, known),
        kept: new Map<string, Known>(),
        accessors,
        privateElements: new Set(classes.flatMap(privateElementsOf)),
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
  return !given.open && [...given.types].every((type) => typeof type !== "string");
}

/**
 * (#9512) The accessors that the instances find, or undefined where one of those on their prototypes is not of a class,
 * does not stay or has no body for direct calls.
 */
function accessorsOf(
  instance: AbstractObject,
  known: KnownTypes,
  code: CodeFacts,
): ReadonlyMap<string, OnlyAccessors> | undefined {
  const names = new Set([...instance.chain()].flatMap((above) => [...above.accessorNames()]));
  const accessors = new Map<string, OnlyAccessors>();
  for (const name of names) {
    if (fieldNames(instance)!.includes(name)) return undefined;
    const above = accessorsAbove(instance, name);
    if (!above) return undefined;
    const runsDirectly = (fn: AbstractObject | undefined): boolean =>
      !fn || (isMemberOf(above.holder, fn, known) && hasPlainBody(fn, known, code));
    if (!runsDirectly(above.accessors.get) || !runsDirectly(above.accessors.set)) return undefined;
    accessors.set(name, above.accessors);
  }
  return accessors;
}

/** Whether the prototype has had the accessor from the definition of its class on. */
function isMemberOf(prototype: AbstractObject, { origin: { at } }: AbstractObject, { flow }: KnownTypes): boolean {
  return typeof at !== "string" && api.isAccessor(at) && flow.madeAt(at.parent, "prototype") === prototype;
}
/** Whether the object or one of its prototypes has an accessor. */
const inheritsCode = (instance: AbstractObject): boolean =>
  [...instance.chain()].some((above) => above.accessorNames().size > 0);

const NO_ACCESSORS: ReadonlyMap<string, OnlyAccessors> = new Map();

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
  const hasPlainCode = (each: AbstractObject): boolean => (each !== maker && hasNoCode(each)) || isPlain(each);
  const elements = classes.flatMap(privateElementsOf);
  // The analysis does not tell two private names with one text apart.
  const areApart =
    new Set(elements.map(({ name }) => name.text)).size === new Set(elements.map(({ name }) => elementOf(name))).size;
  const areFixed = elements.every((element) => code.privateNames.isFixedIn(instance, element));
  return classes.length > 0 && classes.every(hasPlainCode) && areApart && areFixed;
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

/** The prototypes on which every instance looks for `key`, always the same ones, where none has its own and nothing deletes it. */
function prototypesWith(instance: AbstractObject, key: string): readonly AbstractObject[] | undefined {
  if (instance.names()!.includes(key) || instance.runsCode(key)) return undefined;
  const above = settledPrototypes(instance);
  return above?.every((each) => !each.isRemoved(key)) ? above : undefined;
}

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
