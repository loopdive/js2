// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8948) What the analysis (`analysis/object-flow/sealed-layouts.ts`) says about the places of a program, for the
 * constructors whose instances can be structs: its layouts, without those that a struct cannot stand for. (#9117) A
 * function that has a body for each call of the helper that makes it has a view of its places for each of them.
 */
import type { ts } from "../../ts-api.js";
import type { NumberBufferElement } from "../core/number-buffers.js";
import { ts as api } from "../../ts-api.js";
import { type Context, isBlockScoped } from "../analysis/object-flow/contexts.js";
import type { Activation } from "../analysis/object-flow/functions.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isGlobalObject } from "../analysis/object-flow/built-ins.js";
import {
  isNullish,
  type Known,
  mayBeNullish,
  objectsOf,
  only,
  ownObjects,
  type Type,
} from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { ArrayMethod } from "../analysis/object-flow/array-methods.js";
import type { ArrayTest } from "./proven-array-tests.js";
import type { Listing } from "../analysis/object-flow/memory-questions.js";
import type { ListKind } from "../analysis/object-flow/array-forms.js";
import { type ProvenArrays, provenArrays } from "../analysis/object-flow/proven-arrays.js";
import { type OwnDefinitions, ownDefinitions } from "../analysis/object-flow/own-definitions.js";
import {
  ANYTHING,
  type FieldType,
  holdsNumber,
  type SealedLayouts,
  sealedLayouts,
} from "../analysis/object-flow/sealed-layouts.js";
import { steadyObject } from "../analysis/object-flow/steady.js";
import { temporaries } from "../analysis/object-flow/temporaries.js";
import { type KeptProperty, keptReads } from "./kept-properties.js";
import { type ConstantRead, constantReads } from "./constant-reads.js";
import { type KnownCallees, knownCallees } from "./known-callees.js";
import { generalConstruction } from "./general-constructions.js";
import { generalUses, mayCallBuiltIn, namesOf, spelledKey } from "./general-uses.js";
import { partKey, takenApart } from "../analysis/object-flow/pattern-parts.js";
import { isStoreOnlyTarget, isStoreTarget } from "../../shared/binding-writes.js";
import { type NameOfOneRun, namesOfOneRun } from "./names-of-one-run.js";
import { idleObjects } from "./idle-objects.js";
import { type IndexedAccess, indexedAccesses } from "./indexed-accesses.js";
import { hasDirectText } from "./sealed-addends.js";
import { sealedArraysAt } from "./sealed-array-facts.js";
import {
  codeOf,
  fieldKey,
  isNothing,
  type CodeFacts,
  type SealedCallable,
  sealedCallables,
  type SealedFunction,
} from "./sealed-callables.js";
import { hasGenericCall, isOnly, type SealedConstructor, SealedConstructors } from "./sealed-constructors.js";
import { convertsByPrototype } from "./sealed-conversions.js";
import { type SealedInstanceTest, sealedInstanceTests } from "./sealed-instance-tests.js";
import { type SealedCall, sealedInvocations, type SealedTarget } from "./sealed-invocations.js";
import { found, type Places, placesIn } from "./sealed-places.js";
import { type Access, isAccess } from "../analysis/object-flow/source-index.js";
import { type SealedPrint, sealedPrintAt } from "./sealed-printing.js";
import { PrivateNames } from "./sealed-private-names.js";

export type Running = ReadonlyMap<SealedConstructor, SealedCallable>;

/** A member access that instances of sealed constructors reach, or a part of a pattern, which is one too. */
export interface SealedAccess {
  readonly key: string;
  /** Every sealed constructor whose instances reach the access. At least one. */
  readonly receivers: readonly SealedConstructor[];
  /** Whether a value that is no instance of `receivers`, null and undefined aside, can reach it too. */
  readonly hasOtherReceivers: boolean;
  readonly mayBeNullish: boolean;
  /** (#9512) The getters that the read runs, by the receivers that have one. */
  readonly getters: Running;
  /** The setters that the store runs, by the receivers that have one. */
  readonly setters: Running;
}

/** A `new` that makes an instance of a sealed constructor. */
export interface SealedConstruction {
  readonly maker: SealedConstructor;
  /** The constructor's code, where it has a body for direct calls, or "none" for a class that runs none. */
  readonly callable: SealedCallable | "none" | undefined;
  /** (#10771) Whether the callee can be undefined or null. */
  readonly mayBeNullish: boolean;
  /** With `callable`: whether the callee needs no evaluation, since it is there for good. */
  readonly isSteady: boolean;
  /** Whether the constructor can return another instance of its own. */
  readonly mayReturnInstance: boolean;
  /** (#9205) Whether nothing reaches the instance any more when the function around the `new` ends. */
  readonly isTemporary: boolean;
}

/** (#9115) What is known of a value that is one of the arrays of `proven-arrays.ts`, or null or undefined. */
export type SealedArray = ListKind & {
  /** What a read under any index gives. */
  readonly element: FieldType;
  /** Every index below it is in the vector at any time. */
  readonly leastLength: number;
  readonly mayBeNullish: boolean;
};

/** An array that some code makes. */
export type MadeArray = SealedArray & {
  /** (#10758) Whether the code can hand out one array each time it runs: nothing changes it or compares two of them. */
  readonly canBeShared: boolean;
};

export type SealedArrayCall = SealedArray & {
  readonly method: ArrayMethod;
  /** (#9848) The array that a copying method makes, where it is one of these too. */
  readonly made: SealedArray | undefined;
  /** (#9944) How many arguments the function that the method calls can read; 0 for a method that calls none. */
  readonly read: number;
  /** (#10780) What the call answers, and so the function of `reduce` and the element of `find`; for `map`, what its function does. */
  readonly answer: FieldType;
};

/** (#10028) What is known of a value that is a typed array of `proven-arrays.ts`, or null or undefined. */
export interface SealedMemory {
  /** What the memory holds. */
  readonly element: NumberBufferElement;
  /**
   * (#10800) What the typed array can be, where its memory holds the numbers of several and its struct says which. Here it
   * can be only one, where nothing else arrives.
   */
  readonly kinds?: readonly NumberBufferElement[];
  readonly mayBeNullish: boolean;
}

/** (#9664) What a constructor defines on its object: the accesses have a store for each `value`. */
export interface SealedDefinitions extends OwnDefinitions {
  readonly receivers: readonly SealedConstructor[];
  /** The object can be of a constructor that makes no structs. */
  readonly hasOtherReceivers: boolean;
}

export interface SealedArrays {
  /** Whether the program has such arrays. */
  readonly exist: boolean;
  /** (#10028) The memory that the typed array `node` is. */
  memoryOf(node: ts.Expression): SealedMemory | undefined;
  /** The array that `node` makes, other than by a method. */
  madeAt(node: ts.Expression): MadeArray | undefined;
  /** The array whose elements a loop (#9848) or a literal (#9888) reads in turn. */
  iterated(list: ts.Expression): SealedArray | undefined;
  /** (#10800) The list of which a typed array is made; undefined for a length. */
  listedFor(source: ts.Expression): SealedArray | "ordinary" | undefined;
  /** What stands before the dot or the bracket of an access, or what the pattern around a part takes apart. */
  readonly accesses: ReadonlyMap<ts.Node, SealedArray>;
  readonly calls: ReadonlyMap<ts.CallExpression, SealedArrayCall>;
  /** (#9872) What the calls of `Array.isArray` ask about. */
  readonly tests: ReadonlyMap<ts.CallExpression, ArrayTest>;
  /** (#10800) The typed arrays whose elements a call lists. */
  readonly lists: ReadonlyMap<ts.CallExpression, Listing & { readonly memory: SealedMemory }>;
}

/** What holds in some code: over all its runs, or in the body for one of the functions with this text. */
export interface SealedView {
  readonly accesses: ReadonlyMap<ts.Node, SealedAccess>;
  /** (#10719) The accesses of instances whose key can be several names, with what is known for each. */
  readonly choices: ReadonlyMap<ts.Node, ReadonlyMap<string, SealedAccess>>;
  /**
   * (#10187) The accesses whose names the source does not tell, where instances arrive (`indexed-instances.ts`), each with (#10751) what
   * it finds under the names that its key can mean.
   */
  readonly indexed: ReadonlyMap<ts.Node, IndexedAccess>;
  /**
   * (#10199) The method calls that instances reach, and other values that can have a built-in method there. The code can
   * hold each of them twice, and it spells the name: elsewhere `general-uses.ts` makes the instances ordinary objects.
   */
  readonly mixedCalls: ReadonlySet<ts.CallExpression>;
  readonly constructions: ReadonlyMap<ts.Node, SealedConstruction>;
  /** (#9698) The code that a `new` runs directly on a general object. */
  readonly generalConstructions: ReadonlyMap<ts.Node, SealedCallable>;
  /** (#9433) The object literals that make a struct. */
  readonly literals: ReadonlyMap<ts.Node, SealedConstructor>;
  readonly calls: ReadonlyMap<ts.CallExpression, SealedCall>;
  /** The functions that `+` runs to turn an operand into text, where instances reach it. */
  readonly addends: ReadonlyMap<ts.Expression, readonly SealedTarget[]>;
  /** (#9508) The `instanceof` that the class of a struct answers, or that has one answer. */
  readonly instanceTests: ReadonlyMap<ts.BinaryExpression, SealedInstanceTest>;
  readonly arrays: SealedArrays;
  readonly definitions: ReadonlyMap<ts.CallExpression, SealedDefinitions>;
  /** (#9664) The calls of the console that print structs. */
  readonly prints: ReadonlyMap<ts.CallExpression, SealedPrint>;
  typeOf(expression: ts.Expression): FieldType;
  /** (#9690) The reads that a global answers. */
  readonly keptReads: ReadonlyMap<ts.Node, KeptProperty>;
  /** What the local holds, over all its stores. */
  typeOfLocal(local: ts.VariableDeclaration | ts.ParameterDeclaration): FieldType;
  /** The number that every read of the name or the property gives, where it is a constant of the program. */
  constantOf(read: ConstantRead): number | undefined;
  /** (#9530) Whether every use of what the private name refers to reaches a struct. */
  isFixed(name: ts.PrivateIdentifier): boolean;
  readonly callees: KnownCallees;
  /** `name` reads a `let`, `const` or class at the top of a file, and its declaration has run by then. */
  isInitialized(name: ts.Identifier): boolean;
  /** (#10771) Whether `name` is one of `oneRun` that only ever holds numbers. */
  holdsOnlyNumbers(name: ts.Identifier): boolean;
}

/** The accessors that run at the accesses. */
const accessorsIn = ({ accesses, choices, indexed }: SealedView): readonly SealedCallable[] =>
  [
    ...accesses.values(),
    ...[...choices.values()].flatMap((each) => [...each.values()]),
    ...[...indexed.values()].flatMap(({ named }) => named),
  ].flatMap(({ getters, setters }) => [...getters.values(), ...setters.values()]);

export interface SealedFacts extends SealedView {
  readonly fixedElements: ProvenArrays["fixedElements"];
  readonly constructors: readonly SealedConstructor[];
  /** The code that a direct call, `new`, the read of a getter or the store of a setter runs, each with what holds in its body. */
  readonly bodies: ReadonlyMap<SealedCallable, SealedView>;
  /** (#9658) The names that need a global, because those functions close over them. */
  readonly oneRun: readonly NameOfOneRun[];
  /** Whether every read of the local, one before its first store too, finds a number, or every one a Boolean. */
  holdsScalar(local: ts.VariableDeclaration): boolean;
  /** Whether every call of the function has an object as `this`; so has one that nothing calls. */
  receivesObject(fn: ts.Node): boolean;
  /**
   * (#9445) Whether there are structs and they are worth it: general objects with known fields have at most
   * `MOST_GENERAL` times as many accesses. The backends remember where the methods of a general object find its fields,
   * but not in the bodies for direct calls: a few structs beside a large general class, as in Acorn's parser (one in
   * four), cost more than they gain. (#10098) In a program without structs the accesses of its arrays count instead,
   * and (#10261) such programs still gain beside three times as many general ones.
   */
  readonly areWorthStructs: boolean;
  /** (#10795) Whether nothing runs the function object of `fn`. */
  hasIdleObject(fn: ts.Node): boolean;
  /** (#10416) Proven numeric tables can keep their storage when general class accesses dominate. */
  readonly tableMemory?: SealedArrays["memoryOf"];
  /** (#10199) Whether an operator, a key or a template can convert one of the instances. */
  readonly convertsStructs: boolean;
  /**
   * (#9568) Each `new` whose object nothing reaches any more when the function around it ends. It is a general one, unless
   * the structs are worth it and there is one for it.
   */
  readonly temporaryConstructions: ReadonlySet<ts.Node>;
}

const MOST_GENERAL = { besideStructs: 2, besideArrays: 4 } as const;

const NONE_RUNS: Running = new Map();

/** `isVector`: as for `provenArrays`. `hasGlobals`: whether names can get globals (`names-of-one-run.ts`). */
export function sealedFacts(
  types: KnownTypes,
  isVector: (allocation: ts.NewExpression) => boolean,
  replacesBody: CodeFacts["replacesBody"] = () => false,
  hasGlobals = true,
): SealedFacts {
  const arrays = provenArrays(types, isVector);
  const layouts = sealedLayouts(types, arrays);
  const oneRun = hasGlobals ? namesOfOneRun(types, layouts) : [];
  const inGlobals = new Set<ts.Declaration>(oneRun.flatMap(({ declarations }) => declarations));
  const namesItself = (node: ts.Node): boolean => api.isFunctionExpression(node) || api.isClassExpression(node);
  const isAtTop = (declaration: ts.Declaration): boolean =>
    inGlobals.has(declaration) || (!namesItself(declaration) && types.isAtTop(declaration));
  /** (#10808) A `let`, a `const` or a class is in a global only where nothing uses it too early. */
  const isSteady = (declaration: ts.Declaration | undefined): boolean =>
    !!declaration && inGlobals.has(declaration) && (api.isClassExpression(declaration) || isBlockScoped(declaration));
  const isInitialized = (name: ts.Identifier): boolean =>
    types.isInitialized(name) || isSteady(types.declarationOf(name));
  const known: KnownTypes = { ...types, isAtTop, isInitialized };
  const places = placesIn(...known.sources);
  const analysis = { known, arrays, layouts, places, temporary: temporaries(known), replacesBody, oneRun };
  const privateNames = new PrivateNames(known);
  let facts = factsWith(analysis, privateNames);
  while (privateNames.release(facts)) facts = factsWith(analysis, privateNames);
  if (!arrays.exist || facts.constructors.length === 0) return facts;
  // (#10837) The arrays of structs hold references, which only this tells. They were arrays of values before, and these take
  // part in the same places, so the arrays and the structs stay the same ones.
  const structs = new Set<unknown>(facts.constructors.map(({ layout }) => layout));
  const isStruct = (object: AbstractObject): boolean => structs.has(layouts.ofInstance.get(object));
  const lists = provenArrays(types, isVector, isStruct);
  if (!lists.haveReferences) return facts;
  return factsWith({ ...analysis, arrays: lists, layouts: sealedLayouts(types, lists) }, privateNames);
}

/** What the facts are read from, whichever private names are fixed. */
interface Analysis {
  readonly known: KnownTypes;
  readonly arrays: ProvenArrays;
  readonly layouts: SealedLayouts;
  readonly places: Places;
  /** The instances that nothing reaches any more when the function around their `new` ends. */
  readonly temporary: ReadonlySet<AbstractObject>;
  readonly replacesBody: CodeFacts["replacesBody"];
  readonly oneRun: readonly NameOfOneRun[];
}

function factsWith(
  { known, arrays, layouts, places, temporary, replacesBody, oneRun }: Analysis,
  privateNames: PrivateNames,
): SealedFacts {
  const { flow } = known;
  const { contexts, functions } = flow;

  const inNumberGlobals = new Set<ts.Node | undefined>(
    oneRun.filter(({ holdsNumber }) => holdsNumber).flatMap(({ declarations }) => declarations),
  );
  const holdsOnlyNumbers = (name: ts.Identifier): boolean => inNumberGlobals.has(known.declarationOf(name));

  const spreads = (node: ts.NewExpression): boolean => node.arguments?.some(api.isSpreadElement) === true;

  /** The function that makes the instance; the object of a literal has none. */
  const makerOf = (object: AbstractObject): AbstractObject | undefined => flow.madeWith(object, "function");
  /**
   * What `node` makes, where it is always an instance of the one function that it calls, unless that is missing. (#9150) A
   * class runs in no other way than a direct call: its function object throws where `new` does not call it itself.
   */
  const instanceAt = (node: ts.NewExpression): AbstractObject | undefined => {
    const made = known.expression(node);
    const [instance] = objectsOf(made);
    if (!isOnly(made, instance) || !isOnly(known.expression(node.expression), makerOf(instance!))) return undefined;
    return hasGenericCall(instance!) || !spreads(node) ? instance : undefined;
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
    if (!known.covers(fn)) return false;
    const calls = contexts.each(fn, () => (functions.isReached(fn) ? functions.activation(fn) : undefined));
    // A sloppy function gets the global object for undefined, which the call does not do for it.
    const isBound = (type: Type): boolean => typeof type !== "string" && !isGlobalObject(type);
    const isObject = ({ self: { types, open }, isBoxed }: Activation): boolean =>
      !open && !isBoxed && [...types].every(isBound);
    return calls.every((call) => !call || isObject(call));
  };
  const code: CodeFacts = {
    receivesObject,
    replacesBody,
    privateNames,
    isStruct: (object) => constructors.of(object) !== undefined,
  };
  const constructors = new SealedConstructors(
    known,
    layouts,
    code,
    (instance) =>
      !madeOtherwise.has(instance) &&
      !uses.has(instance) &&
      !(uses.isOperand(instance) && !convertsByPrototype(instance, known)) &&
      !places.newTargets.has(instance.origin.at as ts.Node),
  );

  /** (#9568) Whether every object that `node` makes is in `temporary`. */
  const makesTemporary = (node: ts.NewExpression): boolean => {
    const { types, open } = known.expression(node);
    return !open && types.size > 0 && [...types].every((type) => typeof type !== "string" && temporary.has(type));
  };

  const accessOf = (
    { types, open }: Known,
    key: string | undefined,
    { isRead, isStored }: { readonly isRead: boolean; readonly isStored: boolean },
  ): SealedAccess | undefined => {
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
      getters: isRead ? running("get") : NONE_RUNS,
      setters: isStored ? running("set") : NONE_RUNS,
      hasOtherReceivers: open !== undefined || [...types].filter((type) => !isNullish(type)).length > instances.length,
      mayBeNullish: open !== undefined || mayBeNullish({ types }),
    };
  };
  const accessUnder = (node: Access, key: string | undefined) => {
    const use = { isRead: !isStoreOnlyTarget(node), isStored: isStoreTarget(node) };
    return accessOf(known.expression(node.expression), key, use);
  };
  const accessAt = (node: Access) => accessUnder(node, spelledKey(node));
  const choicesAt = (node: Access): ReadonlyMap<string, SealedAccess> | undefined => {
    const names = spelledKey(node) === undefined ? namesOf(node, known) : undefined;
    // Whether instances reach the access does not depend on the name.
    if (!names || !accessUnder(node, names[0])) return undefined;
    return new Map(names.map((name) => [name, accessUnder(node, name)!]));
  };
  const indexedAt = indexedAccesses(known, constructors, accessOf);
  const isMixed = ({ expression: callee }: ts.CallExpression): boolean =>
    isAccess(callee) && accessAt(callee) !== undefined && mayCallBuiltIn(known.expression(callee));
  const partAt = (node: ts.BindingElement): SealedAccess | undefined => {
    const key = partKey(node);
    const whole = key === undefined ? undefined : takenApart(node.parent, known);
    return whole && accessOf(whole, key, { isRead: true, isStored: false });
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
  const invocations = sealedInvocations(known, layouts, constructors, accessAt, callables, (instance) =>
    hasDirectText(instance, known, layouts, code),
  );

  const constructionAt = (node: ts.NewExpression): SealedConstruction | undefined => {
    const instance = instanceAt(node);
    const maker = instance && constructors.of(instance);
    if (!maker) return undefined;
    const fn = makerOf(instance)!;
    const { context, at } = fn.origin;
    const callable = spreads(node) ? undefined : callables.ofNew(fn);
    const result = contexts.within(context, () => known.declared(codeOf(at as ts.Node) as SealedFunction));
    return {
      maker,
      callable,
      mayBeNullish: mayBeNullish(known.expression(node.expression)),
      isSteady: callable !== undefined && steadyObject(node.expression, known) === fn,
      mayReturnInstance: ownObjects(result).length > 0,
      isTemporary: temporary.has(instance),
    };
  };

  const generalConstructionAt = (node: ts.NewExpression): SealedCallable | undefined => {
    const instance = spreads(node) ? undefined : instanceAt(node);
    if (!instance || constructors.of(instance)) return undefined;
    return generalConstruction(node, instance, makerOf(instance)!, known, callables);
  };

  const makerAt = (node: ts.ObjectLiteralExpression): SealedConstructor | undefined => {
    const object = literalAt(node);
    return object && constructors.of(object);
  };

  const keptRead = keptReads(known);
  const instanceTestAt = sealedInstanceTests(known, constructors);

  /** (#9674) Whether no call gives the parameter a value. The stores alone do not say then what it starts with. */
  const isNeverGiven = (local: ts.VariableDeclaration | ts.ParameterDeclaration): boolean => {
    if (!api.isParameter(local)) return false;
    const { parent: fn } = local;
    const index = fn.parameters.indexOf(local);
    const given = (): Known => (functions.isReached(fn) ? functions.activation(fn).parameters[index]! : only());
    return contexts.each(fn, given).every(isNothing);
  };
  const viewIn = (context: Context | undefined, places: Places): SealedView => {
    const { accesses, parts, fields, constructions, literals, calls, addends, instanceTests } = places;
    const here =
      <A extends unknown[], V>(get: (...of: A) => V) =>
      (...of: A): V =>
        contexts.within(context, () => get(...of));
    const typeOf = here(layouts.typeOf);
    const definitions = found(calls, here(definitionsAt));
    const defined = [...definitions.values()].flatMap(({ each, receivers }) =>
      each.map(({ name, value }) => [value, firstStore(name, receivers)] as const),
    );
    return {
      accesses: new Map<ts.Node, SealedAccess>([
        ...found(accesses, here(accessAt)),
        ...found(parts, here(partAt)),
        ...found(fields, here(fieldAt)),
        ...defined,
      ]),
      choices: found(accesses, here(choicesAt)),
      definitions,
      indexed: found(accesses, here(indexedAt)),
      mixedCalls: new Set(calls.filter(here(isMixed))),
      prints: found(
        calls,
        here((call) => sealedPrintAt(call, known, constructors, arrays)),
      ),
      isFixed: privateNames.isFixed,
      constructions: found(constructions, here(constructionAt)),
      generalConstructions: found(constructions, here(generalConstructionAt)),
      literals: found(literals, here(makerAt)),
      calls: found(calls, here(callAt)),
      addends: found(addends, here(invocations.addend)),
      instanceTests: found(instanceTests, here(instanceTestAt)),
      arrays: sealedArraysAt({ known, arrays, layouts }, places, here),
      keptReads: found(accesses, here(keptRead)),
      typeOf,
      typeOfLocal: here((local) => (isNeverGiven(local) ? ANYTHING : layouts.typeOfValue(known.declared(local)))),
      constantOf: constantReads(known, typeOf),
      isInitialized: known.isInitialized,
      holdsOnlyNumbers,
      callees: knownCallees(known, here),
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
  const addBodies = (view: SealedView): void => {
    const { calls, constructions, generalConstructions, addends } = view;
    const run = [...[...calls.values()].map(({ targets }) => targets), ...addends.values()].flat();
    const called = [...run.map(({ callable }) => callable), ...[...calls.values()].flatMap(({ after }) => after ?? [])];
    const constructing = [...constructions.values()].flatMap(({ callable }) =>
      callable === "none" ? [] : (callable ?? []),
    );
    for (const callable of [...called, ...constructing, ...generalConstructions.values(), ...accessorsIn(view)])
      addBody(callable);
  };
  addBodies(all);
  const receiverAt = (node: Access | ts.BindingElement): Known | undefined => {
    if (!api.isBindingElement(node)) return known.expression(node.expression);
    return partKey(node) === undefined ? undefined : takenApart(node.parent, known);
  };
  const isGeneral = (node: Access | ts.BindingElement): boolean =>
    !all.accesses.has(node) &&
    !all.choices.has(node) &&
    !all.indexed.has(node) &&
    objectsOf(receiverAt(node) ?? only()).some((object) => layouts.ofInstance.has(object));
  const general = [...places.accesses, ...places.parts].filter(isGeneral);
  const isOfArray = ({ expression }: Access): boolean => arrays.kindOf(known.expression(expression)) !== undefined;
  const hasStructs = constructors.all.length > 0;
  const mostGeneral = hasStructs
    ? MOST_GENERAL.besideStructs * all.accesses.size
    : MOST_GENERAL.besideArrays * places.accesses.filter(isOfArray).length;
  const { isOnlyMemory } = arrays;
  const areWorthStructs = !uses.areAll && (hasStructs || arrays.exist) && general.length <= mostGeneral;
  return {
    ...all,
    fixedElements: arrays.fixedElements,
    constructors: constructors.all,
    bodies,
    oneRun,
    holdsScalar(local) {
      const type = all.typeOfLocal(local);
      return type.nullable === "never" && (holdsNumber(type) || type.kind === "boolean");
    },
    receivesObject,
    hasIdleObject: idleObjects(known, all, bodies, replacesBody),
    areWorthStructs,
    tableMemory:
      !uses.areAll && !areWorthStructs && isOnlyMemory
        ? (array) => (isOnlyMemory(known.expression(array)) ? all.arrays.memoryOf(array) : undefined)
        : undefined,
    convertsStructs: [...layouts.ofInstance.keys()].some((each) => constructors.of(each) && uses.isOperand(each)),
    temporaryConstructions: new Set(places.constructions.filter(makesTemporary)),
  };
}
