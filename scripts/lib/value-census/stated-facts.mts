// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) Every part of today's facts, and every field of what a part states at a place, with what the comparison
// with the answers does with it (`todays-facts.mts`): it holds an answer against it, or none, for the reason given
// here. The types keep the lists whole: a part or a field that the facts gain does not compile until it is named.
import type { IndexedAccess } from "../../../src/ir/classes/indexed-accesses.ts";
import type { KeptProperty } from "../../../src/ir/classes/kept-properties.ts";
import type { SealedConstructor } from "../../../src/ir/classes/sealed-constructors.ts";
import type {
  SealedAccess,
  SealedArray,
  SealedArrays,
  SealedConstruction,
  SealedDefinitions,
  SealedFacts,
  SealedView,
} from "../../../src/ir/classes/sealed-facts.ts";
import type { SealedInstanceTest } from "../../../src/ir/classes/sealed-instance-tests.ts";
import type { SealedCall } from "../../../src/ir/classes/sealed-invocations.ts";
import type { ts } from "../../../src/ts-api.ts";

export const COMPARED = "compared";

/** For each name: `COMPARED`, or why no answer is held against it. */
type Treated<Stated> = Readonly<Record<keyof Stated, string>>;

/** The names of a list that are compared: what the answers imply has to give each of them. */
export type ComparedOf<List> = { [Name in keyof List]: List[Name] extends typeof COMPARED ? Name : never }[keyof List];

const ASKED_AT_A_NODE =
  "a function that the lowering asks at a node of its choice: it gives the type of the flow's value there with the function of the layouts, as the answers do";
const OF_NAMES = "asked of the names of the program, and not of a value";
const OF_THE_SPELLING = "the form of the call, which its spelling tells";
const OF_THE_KEYS =
  "which names a key that the file does not spell can mean is asked of the flow; each statement under a name is compared as an access";
const OF_ESCAPES =
  "the proof that nothing reaches an object any more: no question of the four asks how long it is reached";
const OF_THE_CALL = "what the call of `Object.defineProperty` spells";
const OF_ARRAYS =
  "asked of the analysis of arrays at a node of the lowering's choice; the kind of an array is compared at the accesses";

export const PARTS = {
  accesses: COMPARED,
  choices: COMPARED,
  indexed: COMPARED,
  mixedCalls: "the answers name the functions of a call, and not how each of them is called",
  constructions: COMPARED,
  generalConstructions: COMPARED,
  literals: COMPARED,
  calls: COMPARED,
  addends:
    "no access and no call is spelled where `+` makes a text of an operand, so no question asks what runs there; that something runs each of their functions is compared with the bodies",
  instanceTests: COMPARED,
  arrays: COMPARED,
  definitions: COMPARED,
  prints: "what the console prints of an object is no question of the four",
  typeOf: ASKED_AT_A_NODE,
  keptReads: COMPARED,
  typeOfLocal: ASKED_AT_A_NODE,
  constantOf:
    "the number that a name or a property always holds: the answers give the type of a value, and not the value",
  isFixed: "asked of the private names of a class, which only its own code spells",
  callees:
    "whether a callee is some function of the program, whichever: the answers tell only the functions that they can name",
  isInitialized: OF_NAMES,
  fixedElements: "a list for the backend of the kinds of fixed arrays that the program has",
  constructors: COMPARED,
  bodies: COMPARED,
  oneRun: OF_NAMES,
  holdsScalar: ASKED_AT_A_NODE,
  receivesObject:
    "what a function gets as `this`: the answers name the functions of a call, and not what each of them gets",
  areWorthStructs: "today's decision itself: whether the program gets structs at all",
  hasIdleObject: "whether anything runs a function object: it decides which bodies the code keeps",
  tableMemory: "today's decision on how a typed array is held where the program gets no structs",
  convertsStructs:
    "whether an operator makes a text or a number of an instance, where no access and no call is spelled",
  temporaryConstructions: OF_ESCAPES,
} as const satisfies Treated<SealedFacts>;

export const ARRAY_PARTS = {
  exist: "whether the program has proven arrays at all",
  memoryOf: OF_ARRAYS,
  madeAt: OF_ARRAYS,
  iterated: OF_ARRAYS,
  listedFor: OF_ARRAYS,
  accesses: COMPARED,
  calls:
    "what a method of an array does is asked of the analysis of arrays; the answers name the function that the call runs",
  tests: "what `Array.isArray` finds is asked of the analysis of arrays",
  lists: "which typed arrays a call lists is asked of the analysis of arrays",
} as const satisfies Treated<SealedArrays>;

/** What a compared part states at a place, field by field. A part that is not here states one thing, and that is compared. */
export const FIELDS = {
  accesses: {
    key: COMPARED,
    receivers: COMPARED,
    hasOtherReceivers: COMPARED,
    mayBeNullish: COMPARED,
    getters: COMPARED,
    setters: COMPARED,
  } as const satisfies Treated<SealedAccess>,
  indexed: { named: OF_THE_KEYS, isAny: OF_THE_KEYS } as const satisfies Treated<IndexedAccess>,
  keptReads: { key: COMPARED, stores: COMPARED } as const satisfies Treated<KeptProperty>,
  calls: {
    targets: COMPARED,
    lacksMethod: COMPARED,
    access: OF_THE_SPELLING,
    place: OF_THE_SPELLING,
    mayBeNullish: COMPARED,
    self: OF_THE_SPELLING,
    args: OF_THE_SPELLING,
    after:
      "the fields of the class around a `super(…)`, which its text names; that something runs them is compared with the bodies",
  } as const satisfies Treated<SealedCall>,
  constructions: {
    maker: COMPARED,
    callable: COMPARED,
    isSteady:
      "whether finding the callee runs code or can throw: the answers say that of an access, and nothing of a name whose declaration has not run",
    mayReturnInstance:
      "whether the constructor can return an object that the file makes: the type of a value names its kind, and not who makes its objects",
    isTemporary: OF_ESCAPES,
  } as const satisfies Treated<SealedConstruction>,
  instanceTests: {
    passing: COMPARED,
    areAllStructs: COMPARED,
    others: COMPARED,
  } as const satisfies Treated<SealedInstanceTest>,
  "arrays.accesses": {
    form: COMPARED,
    elements: COMPARED,
    element:
      "the type of what the arrays' analysis names as their elements (`elementOf`), by the function of the layouts",
    leastLength: "how long an array is at least: no question of the four",
    mayBeNullish: COMPARED,
  } as const satisfies Treated<SealedArray>,
  definitions: {
    method: OF_THE_CALL,
    self: OF_THE_CALL,
    args: OF_THE_CALL,
    each: OF_THE_CALL,
    receivers: COMPARED,
    hasOtherReceivers: COMPARED,
  } as const satisfies Treated<SealedDefinitions>,
  constructors: {
    isLiteral: "what the declaration of the layout is",
    layout: COMPARED,
    context: COMPARED,
    hasOnePrototype:
      "whether every instance has the same prototype: asked of the flow, for the global of that prototype",
    kept: COMPARED,
    accessors: COMPARED,
    privateElements: "the private elements of a class, which its text names",
  } as const satisfies Treated<SealedConstructor>,
} as const;

/** `part.field`, with why no answer is held against it, for every part and field that is not compared. */
export const NOT_COMPARED: ReadonlyMap<string, string> = new Map(
  [
    ...Object.entries(PARTS),
    ...Object.entries(ARRAY_PARTS).map(([part, why]) => [`arrays.${part}`, why] as const),
    ...Object.entries(FIELDS).flatMap(([part, fields]) =>
      Object.entries(fields).map(([field, why]) => [`${part}.${field}`, why] as const),
    ),
  ].filter(([, why]) => why !== COMPARED),
);

/**
 * The compared parts that the answers imply no statement of: each statement of the facts is held against the answers,
 * and one that the facts lack does not show.
 */
export const STATED_ALONE = {
  keptReads:
    "a global answers a read where nothing but assignments stores the property, over the whole program: the answers say where one access finds its property, and not which others store there. The stores of each statement are held against every store that the answers place with it",
} as const satisfies Partial<Record<ComparedOf<typeof PARTS>, string>>;

type Stating = { readonly size: number; has(node: ts.Node): boolean };

const isStating = (part: unknown): part is Stating => part instanceof Map || part instanceof Set;

/** The parts of a view that state something at nodes of the program, by their names: those of its arrays as `arrays.…`. */
export const statingIn = (view: SealedView): ReadonlyMap<string, Stating> =>
  new Map(
    [
      ...Object.entries(view),
      ...Object.entries(view.arrays).map(([part, stated]) => [`arrays.${part}`, stated] as const),
    ].filter((named): named is [string, Stating] => isStating(named[1])),
  );

export const statesAt = (view: SealedView, node: ts.Node): boolean =>
  [...statingIn(view).values()].some((stated) => stated.has(node));
