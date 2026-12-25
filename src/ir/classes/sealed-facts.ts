// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) What the analysis (`analysis/object-flow/sealed-layouts.ts`) says about the places of one source, for the
 * constructors whose instances can be structs: its layouts, without those that a struct cannot stand for. (#9117) A
 * function that has a body for each call of the helper that makes it has a view of its places for each of them.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import type { Context } from "../analysis/object-flow/contexts.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish, type Known, objectsOf, only, ownObjects } from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import { type ArrayKind, type ArrayMethod, provenArrays } from "../analysis/object-flow/proven-arrays.js";
import { type FieldType, sealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import { steadyObject } from "../analysis/object-flow/steady.js";
import { type ConstantRead, constantReads } from "./constant-reads.js";
import { generalUses, spelledKey } from "./general-uses.js";
import { partKey, takenApart } from "../analysis/object-flow/pattern-parts.js";
import { hasDirectText } from "./sealed-addends.js";
import { hasPlainBody, type SealedCallable, sealedCallables } from "./sealed-callables.js";
import { codeOf } from "./sealed-classes.js";
import { isOnly, type SealedConstructor, SealedConstructors } from "./sealed-constructors.js";
import { type SealedCall, sealedInvocations, type SealedTarget } from "./sealed-invocations.js";
import { type Access, type Places, placesIn } from "./sealed-places.js";

/** A member access that instances of sealed constructors reach, or a part of a pattern, which is one too. */
export interface SealedAccess {
  readonly key: string;
  /** Every sealed constructor whose instances reach the access. At least one. */
  readonly receivers: readonly SealedConstructor[];
  /** Whether a value that is no instance of `receivers`, null and undefined aside, can reach it too. */
  readonly hasOtherReceivers: boolean;
  readonly mayBeNullish: boolean;
}

/** A `new` that makes an instance of a sealed constructor. */
export interface SealedConstruction {
  readonly maker: SealedConstructor;
  /** The constructor's code, where it has a body for direct calls and the callee is never undefined or null. */
  readonly callable: SealedCallable | undefined;
  /** With `callable`: whether the callee needs no evaluation, since it is there for good. */
  readonly isSteady: boolean;
  /** Whether the constructor can return another instance of its own. */
  readonly mayReturnInstance: boolean;
}

/** (#9115) What is known of a value that is one of the arrays of `proven-arrays.ts`, or null or undefined. */
export type SealedArray = ArrayKind & {
  /** What a read under any index gives. */
  readonly element: FieldType;
  readonly mayBeNullish: boolean;
};

export interface SealedArrays {
  /** Whether the program has such arrays. */
  readonly exist: boolean;
  /** The array that `node` makes. */
  madeAt(node: ts.Expression): SealedArray | undefined;
  /** What stands before the dot or the bracket of an access, or what the pattern around a part takes apart. */
  readonly accesses: ReadonlyMap<ts.Node, SealedArray>;
  readonly calls: ReadonlyMap<ts.CallExpression, SealedArray & { readonly method: ArrayMethod }>;
}

/** What holds in some code: over all its runs, or in the body for one of the functions with this text. */
export interface SealedView {
  readonly accesses: ReadonlyMap<ts.Node, SealedAccess>;
  readonly constructions: ReadonlyMap<ts.Node, SealedConstruction>;
  /** (#9433) The object literals that make a struct. */
  readonly literals: ReadonlyMap<ts.Node, SealedConstructor>;
  readonly calls: ReadonlyMap<ts.CallExpression, SealedCall>;
  /** The functions that `+` runs to turn an operand into text, where instances reach it. */
  readonly addends: ReadonlyMap<ts.Expression, readonly SealedTarget[]>;
  readonly arrays: SealedArrays;
  typeOf(expression: ts.Expression): FieldType;
  /** What the local holds, over all its stores. */
  typeOfLocal(local: ts.VariableDeclaration | ts.ParameterDeclaration): FieldType;
  /** The number that every read of the name or the property gives, where it is a constant of the program. */
  constantOf(read: ConstantRead): number | undefined;
}

export interface SealedFacts extends SealedView {
  readonly constructors: readonly SealedConstructor[];
  /** The functions that a direct call or `new` runs, each with what holds in its body. */
  readonly bodies: ReadonlyMap<SealedCallable, SealedView>;
  /** Whether every read of the local, one before its first store too, finds a number, or every one a Boolean. */
  holdsScalar(local: ts.VariableDeclaration): boolean;
  /** Whether every call of the function has an object as `this`; so has one that nothing calls. */
  receivesObject(fn: ts.Node): boolean;
}

export function sealedFacts(source: ts.SourceFile, known: KnownTypes): SealedFacts {
  const { flow } = known;
  const { contexts, functions } = flow;
  const arrays = provenArrays(source, known);
  const layouts = sealedLayouts(known, arrays);
  const places = placesIn(source);

  /** The function that makes the instance; the object of a literal has none. */
  const makerOf = (object: AbstractObject): AbstractObject | undefined => flow.madeWith(object, "function");
  const isClass = (fn: AbstractObject): boolean => fn.code?.isClass === true;
  /** Whether structs can stand for what `maker` makes: `new` of a class needs a body for direct calls. */
  const isPlainMaker = (maker: AbstractObject | undefined): boolean =>
    !maker || !isClass(maker) || hasPlainBody(maker, known, receivesObject);
  /** Whether a direct call can run the constructor: it is there, and the arguments are listed. */
  const runsDirectly = (node: ts.NewExpression): boolean =>
    !node.arguments?.some(api.isSpreadElement) && known.expression(node.expression).types.size === 1;
  /**
   * What `node` makes, where it is always an instance of the one function that it calls. (#9425) A class runs in no
   * other way than a direct call: its function object throws where `new` does not call it itself.
   */
  const instanceAt = (node: ts.NewExpression): AbstractObject | undefined => {
    const made = known.expression(node);
    const [instance] = objectsOf(made);
    if (!instance || !isOnly(made, instance)) return undefined;
    const maker = makerOf(instance)!;
    const isDirect = isOnly(known.expression(node.expression), maker) && (!isClass(maker) || runsDirectly(node));
    return isDirect ? instance : undefined;
  };
  /** The object that `node` makes, where it is the same one of the analysis in all its runs. */
  const literalAt = (node: ts.ObjectLiteralExpression): AbstractObject | undefined => {
    const made = known.expression(node);
    const [object] = objectsOf(made);
    return isOnly(made, object) ? object : undefined;
  };
  const madeOtherwise = new Set([
    ...places.constructions.flatMap((node) => (instanceAt(node) ? [] : objectsOf(known.expression(node)))),
    ...places.literals.flatMap((node) => (literalAt(node) ? [] : objectsOf(known.expression(node)))),
  ]);
  const uses = generalUses(source, known);
  const receivesObject = (fn: ts.Node): boolean => {
    const selves = contexts.each(fn, () => (functions.isReached(fn) ? functions.activation(fn).self : only()));
    return selves.every(({ types, open }) => !open && [...types].every((type) => typeof type !== "string"));
  };
  const constructors = new SealedConstructors(
    known,
    layouts,
    (instance) =>
      !madeOtherwise.has(instance) &&
      !uses.has(instance) &&
      isPlainMaker(makerOf(instance)) &&
      !(uses.isAddend(instance) && !hasDirectText(instance, known, layouts, receivesObject)) &&
      !places.newTargets.has(instance.origin.at as ts.Node),
  );

  const accessOf = ({ types, open }: Known, key: string | undefined): SealedAccess | undefined => {
    const instances = [...types].filter(
      (type) => typeof type !== "string" && constructors.of(type) !== undefined,
    ) as AbstractObject[];
    if (instances.length === 0 || key === undefined) return undefined;
    for (const instance of instances) constructors.reach(instance, key);
    return {
      key,
      receivers: instances.map((instance) => constructors.of(instance)!),
      hasOtherReceivers: open !== undefined || [...types].filter((type) => !isNullish(type)).length > instances.length,
      mayBeNullish: open !== undefined || [...types].some(isNullish),
    };
  };
  const accessAt = (node: Access) => accessOf(known.expression(node.expression), spelledKey(node));
  const partAt = (node: ts.BindingElement): SealedAccess | undefined => {
    const key = partKey(node);
    const whole = key === undefined ? undefined : takenApart(node.parent, known);
    return whole && accessOf(whole, key);
  };
  const arrayOf = (value: Known): SealedArray | undefined => {
    const kind = arrays.kindOf(value);
    const element = (): FieldType => layouts.typeOfValue(arrays.elementOf(value));
    return kind && { ...kind, element: element(), mayBeNullish: [...value.types].some(isNullish) };
  };
  const arrayAt = (node: ts.Expression) => arrayOf(known.expression(node));
  const arrayOfPart = ({ parent }: ts.BindingElement) => {
    const whole = api.isArrayBindingPattern(parent) ? takenApart(parent, known) : undefined;
    return whole && arrayOf(whole);
  };
  const arrayCallAt = (call: ts.CallExpression) => {
    const method = arrays.methodAt(call);
    const array = method && arrayAt((call.expression as Access).expression);
    return array && { ...array, method };
  };
  const calls = new Map<object, SealedCall | undefined>();
  const callAt = (call: ts.CallExpression): SealedCall | undefined => {
    const here = contexts.copy(call, call);
    if (!calls.has(here)) {
      calls.set(here, undefined); // for a function that hands its arguments on to itself
      calls.set(here, invocations.call(call));
    }
    return calls.get(here);
  };
  const callableOf = sealedCallables(known, layouts, receivesObject, callAt);
  const invocations = sealedInvocations(known, layouts, constructors, accessAt, callableOf);

  const constructionAt = (node: ts.NewExpression): SealedConstruction | undefined => {
    const instance = instanceAt(node);
    const maker = instance && constructors.of(instance);
    if (!maker) return undefined;
    const fn = makerOf(instance)!;
    const { context, at } = fn.origin;
    const callable = runsDirectly(node) ? callableOf(fn) : undefined;
    const result = contexts.within(context, () => known.declared(codeOf(at as ts.Node)!));
    return {
      maker,
      callable,
      isSteady: callable !== undefined && steadyObject(node.expression, known) === fn,
      mayReturnInstance: ownObjects(result).length > 0,
    };
  };

  const makerAt = (node: ts.ObjectLiteralExpression): SealedConstructor | undefined => {
    const object = literalAt(node);
    return object && constructors.of(object);
  };

  const viewIn = (
    context: Context | undefined,
    { accesses, parts, constructions, literals, calls, addends }: Places,
  ): SealedView => {
    const here =
      <K, V>(get: (of: K) => V) =>
      (of: K): V =>
        contexts.within(context, () => get(of));
    const typeOf = here(layouts.typeOf);
    return {
      accesses: new Map<ts.Node, SealedAccess>([...found(accesses, here(accessAt)), ...found(parts, here(partAt))]),
      constructions: found(constructions, here(constructionAt)),
      literals: found(literals, here(makerAt)),
      calls: found(calls, here(callAt)),
      addends: found(addends, here(invocations.addend)),
      arrays: {
        exist: arrays.exist,
        madeAt: here((node) => (arrays.kindMadeAt(node) ? arrayAt(node) : undefined)),
        accesses: new Map<ts.Node, SealedArray>([
          ...found(
            accesses,
            here(({ expression }) => arrayAt(expression)),
          ),
          ...found(parts, here(arrayOfPart)),
        ]),
        calls: found(calls, here(arrayCallAt)),
      },
      typeOf,
      typeOfLocal: here((local) => layouts.typeOfValue(known.declared(local))),
      constantOf: constantReads(known, typeOf),
    };
  };
  const all = viewIn(undefined, places);
  const bodies = new Map<SealedCallable, SealedView>();
  const addBodies = ({ calls, constructions, addends }: SealedView): void => {
    const run = [...[...calls.values()].map(({ targets }) => targets), ...addends.values()].flat();
    const called = run.map(({ callable }) => callable);
    const constructing = [...constructions.values()].flatMap(({ callable }) => callable ?? []);
    for (const callable of [...called, ...constructing]) {
      if (bodies.has(callable)) continue;
      const { context, fn } = callable;
      const view = context ? viewIn(context, placesIn(fn.body)) : all;
      bodies.set(callable, view);
      if (context) addBodies(view);
    }
  };
  addBodies(all);
  return {
    ...all,
    constructors: constructors.all,
    bodies,
    holdsScalar(local) {
      const { kind, nullable } = all.typeOfLocal(local);
      return nullable === "never" && (kind === "int32" || kind === "number" || kind === "boolean");
    },
    receivesObject,
  };
}

/** What `at` gives for each of the nodes, where it gives something. */
const found = <N extends ts.Node, V>(nodes: readonly N[], at: (node: N) => V | undefined): ReadonlyMap<N, V> =>
  new Map(
    nodes.flatMap((node) => {
      const value = at(node);
      return value === undefined ? [] : [[node, value] as const];
    }),
  );
