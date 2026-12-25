// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) The constructors whose instances can be structs. (#9117) A constructor is a function object of the analysis
 * and not its text: a helper such as `function () { return function () { … }; }` makes one with each call.
 */
import type { ts } from "../../ts-api.js";
import { classHeritage, runsInitializer } from "../../shared/class-syntax.js";
import { ts as api } from "../../ts-api.js";
import type { Context } from "../analysis/object-flow/contexts.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish, type Known, only } from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { SealedLayout, SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import { codeOf, hasPlainBody, isNothing } from "./sealed-callables.js";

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
}

/** The constructors by what stands for their instances in the analysis. */
export class SealedConstructors {
  readonly #byInstance = new Map<AbstractObject, SealedConstructor & { readonly keptKeys: Set<string> }>();
  readonly #instances = new Map<SealedConstructor, AbstractObject>();

  constructor(
    private readonly known: KnownTypes,
    layouts: Pick<SealedLayouts, "ofInstance">,
    receivesObject: (fn: ts.Node) => boolean,
    canBeStruct: (instance: AbstractObject) => boolean,
  ) {
    const { flow } = known;
    const ordinals = new Map<unknown, number>();
    for (const [instance, layout] of layouts.ofInstance) {
      if (!("fields" in layout) || !canBeStruct(instance) || !isPlainConstructor(instance, known, receivesObject))
        continue;
      const ordinal = ordinals.get(layout.declaration) ?? 0;
      ordinals.set(layout.declaration, ordinal + 1);
      const { context } = flow.madeWith(instance, "function")!.origin;
      const hasOne = hasOnePrototype(instance, known);
      const maker = { layout, context, ordinal, hasOnePrototype: hasOne, keptKeys: new Set<string>() };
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
  const runsCode = (above: AbstractObject): boolean =>
    (["get", "set"] as const).some((accessor) => {
      const { types, open } = above.accessors(accessor);
      return types.size > 0 || open !== undefined;
    });
  return isObject && ![...instance.chain()].some(runsCode);
}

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
  return (
    typeof above === "object" &&
    others.length === 0 &&
    above.origin.isOnlyOne() &&
    flow.madeWith(instance, "function")!.origin.isOnlyOne()
  );
}

/** Whether every instance finds one value under `key` on its prototypes, which was there before the first instance. */
export function keepsInherited(instance: AbstractObject, key: string): boolean {
  if (instance.names()!.includes(key)) return false;
  const chain = [...instance.chain()];
  const isOneChain = chain.every(({ prototypes }) => prototypes.types.size <= 1 && !prototypes.open);
  const isSettled = (above: AbstractObject): boolean =>
    !above.isHandedOut && !above.listed && (!above.offers(key) || above.lastStore(key) < instance.born);
  return isOneChain && chain.every((object) => object === instance || isSettled(object));
}
