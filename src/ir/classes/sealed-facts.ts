// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) What the analysis (`analysis/object-flow/sealed-layouts.ts`) says about the places of a program, for the
 * constructors whose instances can be structs: its layouts, without those that a struct cannot stand for. (#9117) A
 * function that has a body for each call of the helper that makes it has a view of its places for each of them.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import type { Context } from "../analysis/object-flow/contexts.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish, type Known, objectsOf, only, ownObjects } from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { ArrayMethod } from "../analysis/object-flow/array-uses.js";
import { type ArrayKind, type ProvenArrays, provenArrays } from "../analysis/object-flow/proven-arrays.js";
import { definedName, type OwnDefinitions, ownDefinitions } from "../analysis/object-flow/own-definitions.js";
import { type FieldType, type SealedLayouts, sealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import { steadyObject } from "../analysis/object-flow/steady.js";
import { temporaries } from "../analysis/object-flow/temporaries.js";
import { type ConstantRead, constantReads } from "./constant-reads.js";
import { generalUses, spelledKey } from "./general-uses.js";
import { isStoreOnlyTarget, isStoreTarget } from "../../shared/binding-writes.js";
import { hasDirectText, type SealedAddend } from "./sealed-addends.js";
import { codeOf, fieldKey, type SealedCallable, sealedCallables, type SealedFunction } from "./sealed-callables.js";
import { hasGenericCall, isOnly, type SealedConstructor, SealedConstructors } from "./sealed-constructors.js";
import { type SealedInstanceTest, sealedInstanceTests } from "./sealed-instance-tests.js";
import { type SealedCall, sealedInvocations, type SealedTarget } from "./sealed-invocations.js";
import { type Access, type Places, placesIn } from "./sealed-places.js";
import { type SealedPrint, sealedPrintAt } from "./sealed-printing.js";
import { PrivateNames } from "./sealed-private-names.js";

export type Running = ReadonlyMap<SealedConstructor, SealedCallable>;

/** A member access that instances of sealed constructors reach. */
export interface SealedAccess {
  readonly key: string;
  /** Every sealed constructor whose instances reach the access. At least one. */
  readonly receivers: readonly SealedConstructor[];
  /** Whether a value that is no instance of `receivers`, null and undefined aside, can reach it too. */
  readonly hasOtherReceivers: boolean;
  readonly mayBeNullish: boolean;
  /** (#9664) Whether no instance of `receivers` ever has the key, nor a prototype of one. */
  readonly isMissing: boolean;
  /** (#9512) The getters that the read runs, by the receivers that have one. */
  readonly getters: Running;
  /** The setters that the store runs, by the receivers that have one. */
  readonly setters: Running;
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
  /** (#9205) Whether nothing reaches the instance any more when the function around the `new` ends. */
  readonly isTemporary: boolean;
}

/** (#9115) What is known of a value that is one of the arrays of `proven-arrays.ts`, or null or undefined. */
export type SealedArray = ArrayKind & {
  /** What a read under any index gives. */
  readonly element: FieldType;
  /** Every index below it is in the vector at any time. */
  readonly leastLength: number;
  readonly mayBeNullish: boolean;
};

/** (#9664) What a constructor defines on its object: the accesses have a store for each `value`. */
export interface SealedDefinitions extends OwnDefinitions {
  readonly receivers: readonly SealedConstructor[];
  /** The object can be of a constructor that makes no structs. */
  readonly hasOtherReceivers: boolean;
}

export interface SealedArrays {
  /** Whether the program has such arrays. */
  readonly exist: boolean;
  /** The array that `node` makes. */
  madeAt(node: ts.Expression): SealedArray | undefined;
  /** What stands before the dot or the bracket of an access. */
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
  readonly addends: ReadonlyMap<ts.Expression, readonly SealedAddend[]>;
  /** (#9508) The `instanceof` that the class of a struct answers, or that has one answer. */
  readonly instanceTests: ReadonlyMap<ts.BinaryExpression, SealedInstanceTest>;
  readonly arrays: SealedArrays;
  readonly definitions: ReadonlyMap<ts.CallExpression, SealedDefinitions>;
  /** (#9664) The calls of the console that print structs. */
  readonly prints: ReadonlyMap<ts.CallExpression, SealedPrint>;
  typeOf(expression: ts.Expression): FieldType;
  /** What the local holds, over all its stores. */
  typeOfLocal(local: ts.VariableDeclaration | ts.ParameterDeclaration): FieldType;
  /** The number that every read of the name or the property gives, where it is a constant of the program. */
  constantOf(read: ConstantRead): number | undefined;
  /** (#9530) Whether every use of what the private name refers to reaches a struct. */
  isFixed(name: ts.PrivateIdentifier): boolean;
  /** `name` reads a `let`, `const` or class at the top of a file, and its declaration has run by then. */
  isInitialized(name: ts.Identifier): boolean;
}

export interface SealedFacts extends SealedView {
  readonly constructors: readonly SealedConstructor[];
  /** The code that a direct call, `new`, the read of a getter or the store of a setter runs, each with what holds in its body. */
  readonly bodies: ReadonlyMap<SealedCallable, SealedView>;
  /** Whether every read of the local, one before its first store too, finds a number, or every one a Boolean. */
  holdsScalar(local: ts.VariableDeclaration): boolean;
  /** Whether every call of the function has an object as `this`; so has one that nothing calls. */
  receivesObject(fn: ts.Node): boolean;
  /**
   * (#9445) Whether the structs are worth it: general objects with known fields have at most `MOST_GENERAL` times as many
   * accesses. The backends remember where the methods of a general object find its fields, but not in the bodies for
   * direct calls: a few structs beside a large general class, as in Acorn's parser (one in seven), cost more than they gain.
   */
  readonly areWorthStructs: boolean;
}

const MOST_GENERAL = 4;

const NONE_RUNS: Running = new Map();

export function sealedFacts(known: KnownTypes): SealedFacts {
  const arrays = provenArrays(known);
  const layouts = sealedLayouts(known, arrays);
  const places = placesIn(...known.sources);
  const analysis = { known, arrays, layouts, places, temporary: temporaries(known, layouts.sealed) };
  const privateNames = new PrivateNames(known);
  let facts = factsWith(analysis, privateNames);
  while (privateNames.release(facts)) facts = factsWith(analysis, privateNames);
  return facts;
}

/** What the facts are read from, whichever private names are fixed. */
interface Analysis {
  readonly known: KnownTypes;
  readonly arrays: ProvenArrays;
  readonly layouts: SealedLayouts;
  readonly places: Places;
  /** The instances that nothing reaches any more when the function around their `new` ends. */
  readonly temporary: ReadonlySet<AbstractObject>;
}

function factsWith({ known, arrays, layouts, places, temporary }: Analysis, privateNames: PrivateNames): SealedFacts {
  const { flow } = known;
  const { contexts, functions } = flow;

  /** Whether the callee is one known function, never undefined or null, and no argument is spread. */
  const runsDirectly = (node: ts.NewExpression): boolean =>
    !node.arguments?.some(api.isSpreadElement) && known.expression(node.expression).types.size === 1;

  /** The function that makes the instance; the object of a literal has none. */
  const makerOf = (object: AbstractObject): AbstractObject | undefined => flow.madeWith(object, "function");
  /**
   * What `node` makes, where it is always an instance of the one function that it calls. (#9150) A class runs in no
   * other way than a direct call: its function object throws where `new` does not call it itself.
   */
  const instanceAt = (node: ts.NewExpression): AbstractObject | undefined => {
    const made = known.expression(node);
    const [instance] = objectsOf(made);
    if (!isOnly(made, instance) || !isOnly(known.expression(node.expression), makerOf(instance!))) return undefined;
    return hasGenericCall(instance!) || runsDirectly(node) ? instance : undefined;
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
  const uses = generalUses(known, privateNames);
  const receivesObject = (fn: ts.Node): boolean => {
    const selves = contexts.each(fn, () => (functions.isReached(fn) ? functions.activation(fn).self : only()));
    return selves.every(({ types, open }) => !open && [...types].every((type) => typeof type !== "string"));
  };
  const code = { receivesObject, privateNames };
  const constructors = new SealedConstructors(
    known,
    layouts,
    code,
    (instance) =>
      !madeOtherwise.has(instance) &&
      !uses.has(instance) &&
      !(uses.isAddend(instance) && !hasDirectText(instance, known, layouts, code)) &&
      !places.newTargets.has(instance.origin.at as ts.Node),
  );

  const accessAt = (node: Access): SealedAccess | undefined => {
    const { types, open } = known.expression(node.expression);
    const key = spelledKey(node);
    const instances = [...types].filter(
      (type) => typeof type !== "string" && constructors.of(type) !== undefined,
    ) as AbstractObject[];
    if (instances.length === 0 || key === undefined) return undefined;
    for (const instance of instances) constructors.reach(instance, key);
    const receivers = instances.map((instance) => constructors.of(instance)!);
    const running = (accessor: "get" | "set"): Running =>
      new Map(
        receivers.flatMap((maker) => {
          const fn = maker.accessors.get(key)?.[accessor];
          return fn ? [[maker, callables.of(fn)!]] : [];
        }),
      );
    return {
      key,
      receivers,
      getters: isStoreOnlyTarget(node) ? NONE_RUNS : running("get"),
      setters: isStoreTarget(node) ? running("set") : NONE_RUNS,
      hasOtherReceivers: open !== undefined || [...types].filter((type) => !isNullish(type)).length > instances.length,
      mayBeNullish: open !== undefined || [...types].some(isNullish),
      isMissing: !instances.some((instance) => instance.canHave(key)),
    };
  };
  const makersOf = (self: Known): SealedConstructor[] =>
    objectsOf(self).flatMap((instance) => constructors.of(instance) ?? []);
  /** The store of a field's first value, which finds the slot in every struct of the class. */
  const firstStore = (key: string, receivers: readonly SealedConstructor[]): SealedAccess => ({
    key,
    receivers,
    getters: NONE_RUNS,
    setters: NONE_RUNS,
    hasOtherReceivers: false,
    mayBeNullish: false,
    isMissing: false,
  });
  /** (#9530) */
  const fieldAt = (node: ts.PropertyDeclaration): SealedAccess | undefined => {
    const key = fieldKey(node.name);
    const receivers = makersOf(functions.activation(node.parent).self);
    return key === undefined || receivers.length === 0 ? undefined : firstStore(key, receivers);
  };
  const definitionsAt = (call: ts.CallExpression): SealedDefinitions | undefined => {
    const own = ownDefinitions(call, flow);
    if (!own) return undefined;
    const { types, open } = known.expression(own.self);
    const receivers = makersOf({ types });
    if (receivers.length === 0) return undefined;
    return { ...own, receivers, hasOtherReceivers: open !== undefined || receivers.length < types.size };
  };
  const arrayAt = (node: ts.Expression): SealedArray | undefined => {
    const value = known.expression(node);
    const kind = arrays.kindOf(value);
    return (
      kind && {
        ...kind,
        element: layouts.typeOfValue(arrays.elementOf(value)),
        leastLength: arrays.leastLength(value),
        mayBeNullish: [...value.types].some(isNullish),
      }
    );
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
  const callables = sealedCallables(known, layouts, code, callAt);
  const invocations = sealedInvocations(known, layouts, constructors, accessAt, callables);

  const constructionAt = (node: ts.NewExpression): SealedConstruction | undefined => {
    const instance = instanceAt(node);
    const maker = instance && constructors.of(instance);
    if (!maker) return undefined;
    const fn = makerOf(instance)!;
    const { context, at } = fn.origin;
    const callable = runsDirectly(node) ? callables.of(fn) : undefined;
    const result = contexts.within(context, () => known.declared(codeOf(at as ts.Node) as SealedFunction));
    return {
      maker,
      callable,
      isSteady: callable !== undefined && steadyObject(node.expression, known) === fn,
      mayReturnInstance: ownObjects(result).length > 0,
      isTemporary: temporary.has(instance),
    };
  };

  const makerAt = (node: ts.ObjectLiteralExpression): SealedConstructor | undefined => {
    const object = literalAt(node);
    return object && constructors.of(object);
  };

  const instanceTestAt = sealedInstanceTests(known, constructors);

  const viewIn = (context: Context | undefined, places: Places): SealedView => {
    const { accesses, fields, constructions, literals, calls, addends, instanceTests } = places;
    const here =
      <K, V>(get: (of: K) => V) =>
      (of: K): V =>
        contexts.within(context, () => get(of));
    const typeOf = here(layouts.typeOf);
    const definitions = found(calls, here(definitionsAt));
    const defined = [...definitions.values()].flatMap(({ each, receivers }) =>
      each.map((definition) => [definition, firstStore(definedName(definition), receivers)] as const),
    );
    return {
      accesses: new Map<ts.Node, SealedAccess>([
        ...found(accesses, here(accessAt)),
        ...found(fields, here(fieldAt)),
        ...defined,
      ]),
      definitions,
      prints: found(
        calls,
        here((call) => sealedPrintAt(call, known, constructors, arrays)),
      ),
      isFixed: privateNames.isFixed,
      constructions: found(constructions, here(constructionAt)),
      literals: found(literals, here(makerAt)),
      calls: found(calls, here(callAt)),
      addends: found(addends, here(invocations.addend)),
      instanceTests: found(instanceTests, here(instanceTestAt)),
      arrays: {
        exist: arrays.exist,
        madeAt: here((node) => (arrays.kindMadeAt(node) ? arrayAt(node) : undefined)),
        accesses: found(
          accesses,
          here(({ expression }) => arrayAt(expression)),
        ),
        calls: found(calls, here(arrayCallAt)),
      },
      typeOf,
      typeOfLocal: here((local) => layouts.typeOfValue(known.declared(local))),
      constantOf: constantReads(known, typeOf),
      isInitialized: known.isInitialized,
    };
  };
  const all = viewIn(undefined, places);
  const bodies = new Map<SealedCallable, SealedView>();
  const addBody = (callable: SealedCallable): void => {
    if (bodies.has(callable)) return;
    const { context, fn, before } = callable;
    const view = context ? viewIn(context, placesIn(fn)) : all;
    bodies.set(callable, view);
    if (context) addBodies(view);
    if (before) addBody(before);
  };
  const addBodies = ({ accesses, calls, constructions, addends }: SealedView): void => {
    const run = [...[...calls.values()].map(({ targets }) => targets), ...addends.values()].flat();
    const called = [
      ...run.flatMap(({ callable }) => callable ?? []),
      ...[...calls.values()].flatMap(({ after }) => after ?? []),
    ];
    const constructing = [...constructions.values()].flatMap(({ callable }) => callable ?? []);
    const running = [...accesses.values()].flatMap(({ getters, setters }) => [
      ...getters.values(),
      ...setters.values(),
    ]);
    for (const callable of [...called, ...constructing, ...running]) addBody(callable);
  };
  addBodies(all);
  const reachesGeneral = ({ expression }: Access): boolean =>
    objectsOf(known.expression(expression)).some((object) => layouts.ofInstance.has(object));
  const general = places.accesses.filter((node) => !all.accesses.has(node) && reachesGeneral(node));
  return {
    ...all,
    constructors: constructors.all,
    bodies,
    holdsScalar(local) {
      const { kind, nullable } = all.typeOfLocal(local);
      return nullable === "never" && (kind === "int32" || kind === "number" || kind === "boolean");
    },
    receivesObject,
    areWorthStructs: general.length <= MOST_GENERAL * all.accesses.size,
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
