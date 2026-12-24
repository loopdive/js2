// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) What the analysis (`analysis/object-flow/sealed-layouts.ts`) says about the places of one source, for the
 * constructors whose instances can be structs: its layouts, without those that a struct cannot stand for.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish, type Known, objectsOf, only } from "../analysis/object-flow/known.js";
import { type NumberArrays, numberArrays } from "../analysis/object-flow/number-arrays.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import {
  type FieldType,
  type SealedLayout,
  type SealedLayouts,
  sealedLayouts,
} from "../analysis/object-flow/sealed-layouts.js";
import { constantVars } from "./constant-vars.js";
import { type SealedCall, sealedCalls } from "./sealed-callables.js";
import { functionAround, generalUses, spelledKey } from "./general-uses.js";

/** A constructor function whose instances are structs. */
export interface SealedConstructor {
  readonly layout: SealedLayout;
  /** Whether every instance inherits from the same object. */
  readonly hasOnePrototype: boolean;
  /** Keys of its accesses that every instance finds on its prototypes, always with the same value. */
  readonly keptKeys: ReadonlySet<string>;
}

/** A member access that instances of sealed constructors reach. */
export interface SealedAccess {
  readonly key: string;
  /** Every sealed constructor whose instances reach the access. At least one. */
  readonly receivers: readonly SealedConstructor[];
  /** Whether a value that is no instance of `receivers`, null and undefined aside, can reach it too. */
  readonly hasOtherReceivers: boolean;
  readonly mayBeNullish: boolean;
}

export interface SealedFacts {
  readonly constructors: readonly SealedConstructor[];
  readonly accesses: ReadonlyMap<ts.Node, SealedAccess>;
  readonly constructions: ReadonlyMap<ts.Node, SealedConstructor>;
  readonly calls: ReadonlyMap<ts.CallExpression, SealedCall>;
  readonly numberArrays: Pick<NumberArrays, "exist" | "isMadeAt"> & {
    /** The accesses of these arrays, and whether null or undefined reaches them too. */
    readonly accesses: ReadonlyMap<ts.Node, boolean>;
  };
  typeOf(expression: ts.Expression): FieldType;
  /** What the local holds, over all its stores. */
  typeOfLocal(local: ts.VariableDeclaration | ts.ParameterDeclaration): FieldType;
  /** Whether every read of the local, one before its first store too, finds a number, or every one a Boolean. */
  holdsScalar(local: ts.VariableDeclaration): boolean;
  /** The number that every read of the name gives, where it is a constant of the program. */
  constantOf(name: ts.Identifier): number | undefined;
  /** Whether every call of the function has an object as `this`; so has one that nothing calls. */
  receivesObject(fn: ts.Node): boolean;
}

export function sealedFacts(source: ts.SourceFile, known: KnownTypes): SealedFacts {
  const { flow } = known;
  const nodes = placesIn(source);
  const constructions = new Map<ts.Node, AbstractObject>();
  const madeOtherwise = new Set<AbstractObject>();
  for (const node of nodes.constructions) {
    const made = known.expression(node);
    const [instance] = objectsOf(made);
    const isDirect =
      instance &&
      isOnly(made, instance) &&
      isOnly(known.expression(node.expression), flow.madeWith(instance, "function"));
    if (isDirect) constructions.set(node, instance);
    else for (const object of objectsOf(made)) madeOtherwise.add(object);
  }
  const uses = generalUses(source, known);
  const canBeStruct = (instance: AbstractObject): boolean =>
    !madeOtherwise.has(instance) && !uses.has(instance) && !nodes.newTargets.has(instance.origin.at as ts.Node);

  const constructors = new Map<AbstractObject, Mutable>();
  const arrays = numberArrays(source, known);
  const layouts = sealedLayouts(known, arrays);
  for (const [instance, layout] of layoutsByInstance(known, layouts))
    if (canBeStruct(instance) && isPlainConstructor(instance, known))
      constructors.set(instance, { layout, hasOnePrototype: hasOnePrototype(instance, known), keptKeys: new Set() });

  const accesses = new Map<ts.Node, SealedAccess>();
  for (const node of nodes.accesses) {
    const { types, open } = known.expression(node.expression);
    const key = spelledKey(node);
    const instances = [...types].filter(
      (type) => typeof type !== "string" && constructors.has(type),
    ) as AbstractObject[];
    if (instances.length === 0 || key === undefined) continue;
    for (const instance of instances) if (keepsInherited(instance, key)) constructors.get(instance)!.keptKeys.add(key);
    accesses.set(node, {
      key,
      receivers: instances.map((instance) => constructors.get(instance)!),
      hasOtherReceivers: open !== undefined || [...types].filter((type) => !isNullish(type)).length > instances.length,
      mayBeNullish: open !== undefined || [...types].some(isNullish),
    });
  }
  const arrayAccesses = new Map<ts.Node, boolean>();
  for (const node of nodes.accesses) {
    const receiver = known.expression(node.expression);
    if (arrays.areAll(receiver)) arrayAccesses.set(node, [...receiver.types].some(isNullish));
  }
  const receivesObject = (fn: ts.Node): boolean => {
    const selves = flow.contexts.each(fn, () =>
      flow.functions.isReached(fn) ? flow.functions.activation(fn).self : only(),
    );
    return selves.every(({ types, open }) => !open && [...types].every((type) => typeof type !== "string"));
  };
  const instanceOf = new Map([...constructors].map(([instance, maker]) => [maker as SealedConstructor, instance]));
  // Without a point in time the read counts the moments before the method was stored too.
  const methodOf = (maker: SealedConstructor, key: string): ts.Node | undefined => {
    const { types, open } = flow.read(only(instanceOf.get(maker)!), key, maker.layout.declaration);
    return layouts.functionOf({ types: new Set([...types].filter((type) => type !== "undefined")), open });
  };
  const typeOfLocal: SealedFacts["typeOfLocal"] = (local) => layouts.typeOfValue(known.declared(local));
  return {
    constructors: [...constructors.values()],
    accesses,
    constructions: new Map(
      [...constructions].flatMap(([node, instance]) => {
        const maker = constructors.get(instance);
        return maker ? [[node, maker] as const] : [];
      }),
    ),
    calls: sealedCalls(nodes.calls, known, layouts, accesses, methodOf, receivesObject),
    numberArrays: { exist: arrays.exist, isMadeAt: arrays.isMadeAt, accesses: arrayAccesses },
    typeOf: layouts.typeOf,
    typeOfLocal,
    holdsScalar(local) {
      const { kind, nullable } = typeOfLocal(local);
      return nullable === "never" && (kind === "int32" || kind === "number" || kind === "boolean");
    },
    constantOf: constantVars(known, layouts.typeOf),
    receivesObject,
  };
}

type Mutable = SealedConstructor & { readonly keptKeys: Set<string> };

const isOnly = ({ types, open }: Known, object: AbstractObject | undefined): boolean =>
  !open && object !== undefined && types.size === 1 && types.has(object);

interface Places {
  readonly accesses: readonly (ts.PropertyAccessExpression | ts.ElementAccessExpression)[];
  readonly constructions: readonly ts.NewExpression[];
  readonly calls: readonly ts.CallExpression[];
  /** The functions that read `new.target`: the constructor's body runs as a call. */
  readonly newTargets: ReadonlySet<ts.Node>;
}

function placesIn(source: ts.SourceFile): Places {
  const accesses: Places["accesses"][number][] = [];
  const constructions: ts.NewExpression[] = [];
  const calls: ts.CallExpression[] = [];
  const newTargets = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (api.isPropertyAccessExpression(node) || api.isElementAccessExpression(node)) accesses.push(node);
    else if (api.isNewExpression(node)) constructions.push(node);
    else if (api.isCallExpression(node)) calls.push(node);
    else if (api.isMetaProperty(node) && node.keywordToken === api.SyntaxKind.NewKeyword)
      newTargets.add(functionAround(node)!);
    api.forEachChild(node, visit);
  };
  visit(source);
  return { accesses, constructions, calls, newTargets };
}

/**
 * The layouts with the object of the analysis they describe. A function that a helper makes once per call has several
 * and gets none: its body is one unit, so its places could not tell the structs apart.
 */
function layoutsByInstance(
  { flow }: KnownTypes,
  { all }: Pick<SealedLayouts, "all">,
): ReadonlyMap<AbstractObject, SealedLayout> {
  const byDeclaration = new Map<ts.Node, SealedLayout | undefined>();
  for (const verdict of all) {
    const isOnlyOne = !byDeclaration.has(verdict.declaration);
    byDeclaration.set(verdict.declaration, isOnlyOne && "fields" in verdict ? verdict : undefined);
  }
  const found = new Map<AbstractObject, SealedLayout>();
  for (const object of flow.objects()) {
    if (flow.madeWith(object, "instance") !== object) continue;
    const layout = byDeclaration.get(object.origin.at as ts.Node);
    if (layout) found.set(object, layout);
  }
  return found;
}

/** A function, not a class, that only `new` runs as a constructor, and whose prototypes hold data. */
function isPlainConstructor(instance: AbstractObject, { flow }: KnownTypes): boolean {
  const { at } = instance.origin;
  if (typeof at === "string" || !(api.isFunctionDeclaration(at) || api.isFunctionExpression(at))) return false;
  const maker = flow.madeWith(instance, "function")!;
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

/** Whether every object of the constructor inherits from the same one. */
function hasOnePrototype(instance: AbstractObject, { flow }: KnownTypes): boolean {
  const [above, ...others] = instance.prototypes.types;
  return (
    typeof above === "object" &&
    others.length === 0 &&
    above.origin.isOnlyOne &&
    flow.madeWith(instance, "function")!.origin.isOnlyOne
  );
}

/** Whether every instance finds one value under `key` on its prototypes, which was there before the first instance. */
function keepsInherited(instance: AbstractObject, key: string): boolean {
  if (instance.names()!.includes(key)) return false;
  const chain = [...instance.chain()];
  const isOneChain = chain.every(({ prototypes }) => prototypes.types.size <= 1 && !prototypes.open);
  const isSettled = (above: AbstractObject): boolean =>
    above.origin.isOnlyOne &&
    !above.isHandedOut &&
    !above.listed &&
    (!above.offers(key) || above.lastStore(key) < instance.born);
  return isOneChain && chain.every((object) => object === instance || isSettled(object));
}
