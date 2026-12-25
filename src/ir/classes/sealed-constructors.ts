// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The constructors whose instances can be structs. (#9117) A constructor is a function object of the analysis
 * and not its text: a helper such as `function () { return function () { … }; }` makes one with each call. (#9433) An
 * object literal stands beside them as the maker of its object.
 */
import type { ts } from "../../ts-api.js";
import { classHeritage, runsInitializer } from "../../shared/class-syntax.js";
import { ts as api } from "../../ts-api.js";
import type { Context } from "../analysis/object-flow/contexts.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish, join, type Known, only, UNDEFINED } from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { SealedLayout, SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import { codeOf, hasPlainBody, isNothing } from "./sealed-callables.js";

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
}

/** The constructors by what stands for their instances in the analysis. */
export class SealedConstructors {
  readonly #byInstance = new Map<AbstractObject, SealedConstructor & { readonly kept: Map<string, Known> }>();

  constructor(
    private readonly known: KnownTypes,
    layouts: Pick<SealedLayouts, "ofInstance">,
    receivesObject: (fn: ts.Node) => boolean,
    canBeStruct: (instance: AbstractObject) => boolean,
  ) {
    const { flow } = known;
    const ordinals = new Map<ts.Node | undefined, number>();
    for (const [instance, layout] of layouts.ofInstance) {
      if (!("fields" in layout) || !canBeStruct(instance)) continue;
      const isLiteral = api.isObjectLiteralExpression(layout.declaration);
      if (isLiteral ? inheritsCode(instance) : !isPlainConstructor(instance, known, receivesObject)) continue;
      const text = isLiteral ? undefined : layout.declaration; // the literals are counted together
      const ordinal = ordinals.get(text) ?? 0;
      ordinals.set(text, ordinal + 1);
      const { context } = (flow.madeWith(instance, "function") ?? instance).origin;
      const hasOne = hasOnePrototype(instance, known);
      const maker = { isLiteral, layout, context, ordinal, hasOnePrototype: hasOne, kept: new Map<string, Known>() };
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

/** A function or a class that only `new` runs as a constructor, and whose prototypes hold data. */
function isPlainConstructor(
  instance: AbstractObject,
  known: KnownTypes,
  receivesObject: (fn: ts.Node) => boolean,
): boolean {
  const { flow } = known;
  const { at } = instance.origin;
  const maker = flow.madeWith(instance, "function");
  if (typeof at === "string" || !maker) return false;
  if (hasGenericCall(instance) ? !isFunction(at) : !isPlainClass(maker, known, receivesObject)) return false;
  // `Reflect.construct` and others that get the function can make objects with it.
  if (maker.listed) return false;
  const given = flow.read(only(maker), "prototype", at);
  const isObject = !given.open && [...given.types].every((type) => typeof type !== "string");
  return isObject && !inheritsCode(instance);
}

/** Whether the object or one of its prototypes has an accessor. */
const inheritsCode = (instance: AbstractObject): boolean =>
  [...instance.chain()].some((above) =>
    (["get", "set"] as const).some((accessor) => {
      const { types, open } = above.accessors(accessor);
      return types.size > 0 || open !== undefined;
    }),
  );

const isFunction = (at: ts.Node): boolean => api.isFunctionDeclaration(at) || api.isFunctionExpression(at);

/** (#9150) Whether `new` can run the constructor as a call. That of a class throws, so it needs a body for direct ones. */
export const hasGenericCall = ({ origin }: AbstractObject): boolean => !api.isClassLike(origin.at as ts.Node);

/** Whether `new` of the class only makes the object and runs constructors on it that can take direct calls. */
function isPlainClass(maker: AbstractObject, known: KnownTypes, receivesObject: (fn: ts.Node) => boolean): boolean {
  const node = maker.origin.at as ts.ClassLikeDeclaration;
  if (runsInitializer(node, "instance") || !hasPlainBody(maker, known, receivesObject)) return false;
  if (!isNothing(known.declared(codeOf(node) as ts.ConstructorDeclaration))) return false;
  if (classHeritage(node) === undefined) return true;
  const parent = parentOf(maker);
  return parent !== undefined && isPlainClass(parent, known, receivesObject);
}

/** The class of the file that another one has as its parent for good. */
export function parentOf(maker: AbstractObject | undefined): AbstractObject | undefined {
  const { types, open } = maker?.prototypes ?? {};
  const [parent, ...others] = types ?? [];
  const isClass = !open && others.length === 0 && typeof parent === "object" && parent.code?.isClass === true;
  return isClass ? parent : undefined;
}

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
  if (instance.names()!.includes(key)) return undefined;
  const [, ...above] = instance.chain();
  const isOneChain = [instance, ...above].every(({ prototypes }) => prototypes.types.size <= 1 && !prototypes.open);
  return isOneChain && above.every((each) => !each.isHandedOut && !each.listed && !each.isRemoved(key))
    ? above
    : undefined;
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
