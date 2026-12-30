// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 D1, Ty, Str2, Str2-c, O2, O2b, F1, G1) The kinds of value the Prepared dynamic value admits, and how each operation
 * of the dynamic-value legalization answers each kind. Every table is a `Record` over `CarrierKind`, so a slice that
 * admits a kind must give it a row in each.
 *
 * Soundness rests on the admitted set: the box arm admits a value only as one of these kinds (`carrierKindOf`), so a
 * test that rules out every other kind proves the last one (`complement`), and a chain over all kinds may leave the
 * last kind untested (`KIND_ORDER`).
 */
import { isInstanceViewed } from "../core/frame-forms.js";
import { DISPOSABLE_STACK_FAMILIES } from "../../shared/contracts/disposable-stacks.js";
import type { PrimitiveObjectConstructor } from "../../runtime/contracts/primitive-object-constructors.js";
import type { IntrinsicId } from "../core/intrinsics.js";
import type { IrFunction, IrInstr, IrType, IrValueId } from "../core/nodes.js";
import type { TagId } from "../core/tag-domain.js";
import type { IrClassShape } from "../core/types.js";
import type { IrFuncRef } from "../core/value-references.js";
import { irOrdinaryObjectCallableDeclaration } from "../runtime/ordinary-object-callables.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { functionValueOperand } from "./function-value-projection.js";
import type { SourceBuiltinCalls } from "./dynamic-builtin-call.js";
import { isArrayLiteralCall } from "./dynamic-realm-calls.js";
import {
  FUNCTION_KINDS,
  FUNCTION_PROTOTYPE_METHODS,
  ITERATOR_OBJECT_FAMILIES,
  REALM_OBJECT_ROWS,
  isFamilyPrimitive,
  type NamedConstructor,
  type RealmFamily,
} from "./builtin-prototype-keys.js";
import { REALM_STRING_FUNCTIONS } from "./realm-string-function-contracts.js";
import type { WellKnownSymbolName } from "../../runtime/contracts/well-known-symbols.js";
import type { OrdinaryObjectRuntimeFeature } from "../runtime/contracts/manifest.js";

/**
 * `typeof`'s answer for each kind. A `typeof` comparison with a literal no kind answers (a typo) is constant false;
 * `typeof null` and an object both answer "object"; (F1) a function value "function"; (#7732) a BigInt "bigint";
 * (#7934) a Symbol "symbol"; (#8039) typeof first follows proxies to their ultimate target.
 */
export const TYPEOF_NAME = {
  number: "number",
  boolean: "boolean",
  string: "string",
  undefined: "undefined",
  null: "object",
  bigint: "bigint",
  symbol: "symbol",
  function: "function",
  proxy: "object",
  object: "object",
} as const;
export type CarrierKind = keyof typeof TYPEOF_NAME;
/** "a number", "an object": the kind as a refusal names a value of it. */
export const article = (kind: CarrierKind) => (kind === "object" ? "an object" : `a ${kind}`);
/** Whether `typeof` of a `kind` can answer `answer` (`equal`), or something else. A proxy answers what its target does. */
export const typeofCanAnswer = (kind: CarrierKind, answer: string, equal: boolean): boolean =>
  kind === "proxy" ? !equal || answer === "object" || answer === "function" : (TYPEOF_NAME[kind] === answer) === equal;
/** The kinds each `typeof` answer stands for: `TYPEOF_NAME` read backwards. */
export const KINDS_OF_TYPEOF: ReadonlyMap<string, readonly CarrierKind[]> = new Map(
  [...new Set(Object.values(TYPEOF_NAME))].map((answer) => [
    answer,
    (Object.keys(TYPEOF_NAME) as CarrierKind[]).filter((kind) => TYPEOF_NAME[kind] === answer),
  ]),
);

/**
 * How the carrier tests for each kind: a runtime predicate ((F1) a function value's is a source closure's wrapper
 * root), (#7732, #7934) a realm contract (a BigInt and a Symbol are realm carriers: the realm's own carrier test), the
 * null test, or (an ordinary object, (#7354 G1) an error included) none of the other kinds' tests. (#8039) A proxy is
 * a realm carrier of its own; every other table gives it an object's row. A chain gives a proxy to a site's arm only
 * where the site answers proxies (`answeringProxies`); every other IR site is the named abort. A realm body that a
 * proxy reaches past those sites (through a function value's call, as a callback's answer, in a property a realm body
 * reads) tests "is an object" as an ordinary object or a closure: it reads the proxy as a non-object, a wrong answer
 * (#8064).
 */
export const KIND_TEST: Readonly<
  Record<CarrierKind, IntrinsicId | "ref.is_null" | "complement" | { readonly realm: OrdinaryObjectRuntimeFeature }>
> = {
  number: "js.value.is_number",
  boolean: "js.value.is_boolean",
  string: "js.value.is_string",
  undefined: "js.extern.is_undefined",
  null: "ref.is_null",
  bigint: { realm: "js.object.is-bigint" },
  symbol: { realm: "js.object.is-symbol" },
  function: "js.value.is_function",
  proxy: { realm: "js.object.is-proxy" },
  object: "complement",
};

/**
 * How ToString (§7.1.17) answers each kind, in the order a chain tests them: the native string it carries, the number
 * formatter, "true"/"false", the kind's own name, or (O2b) an object's ((#7354 G1) an error's too) and (F2) a
 * function's OrdinaryToPrimitive (`ordinary-to-primitive.ts`), which calls an own conversion method, or (#7732) a
 * BigInt's exact radix-10 format (`js.object.bigint-to-string`), or (#7934) a Symbol's TypeError (step 2); a
 * function's absent `toString` is Function.prototype.toString, its source text, when carried by the
 * closure (#8327), otherwise the existing fallback. The last kind is reached untested because the chain is total over this table; an object stays
 * last, the complement of the others.
 */
export const TO_STRING_ARM: Readonly<
  Record<CarrierKind, "as-string" | "format" | "boolean" | "name" | "bigint-format" | "type-error" | "to-primitive">
> = {
  string: "as-string",
  number: "format",
  boolean: "boolean",
  undefined: "name",
  null: "name",
  bigint: "bigint-format",
  symbol: "type-error",
  function: "to-primitive",
  proxy: "to-primitive",
  object: "to-primitive",
};
export const KIND_ORDER = Object.keys(TO_STRING_ARM) as readonly CarrierKind[];

/**
 * How `+` (§13.15.3) takes each kind: a string makes the addition a concatenation, and any other primitive is summed
 * through ToNumber; (F2) an object's and a function's role is their ToPrimitive's (`ordinary-to-primitive.ts`), taken
 * first. (#7732) A BigInt concatenates through its ToString; (#8349) its numeric `+` is BigInt::add or a mixed sum's
 * TypeError, decided inside the numeric arm (`bigintArithmeticOr`). (#7934) A Symbol's is ToNumber's TypeError, where
 * the other side is no string (a string concatenates, and ToString of the Symbol throws there).
 */
export const ADD_ROLE: Readonly<Record<CarrierKind, "concat" | "numeric" | "type-error" | "to-primitive">> = {
  number: "numeric",
  boolean: "numeric",
  string: "concat",
  undefined: "numeric",
  null: "numeric",
  bigint: "numeric",
  symbol: "type-error",
  function: "to-primitive",
  proxy: "to-primitive",
  object: "to-primitive",
};

/**
 * (#7354 F2) Whether each kind's values are objects: a conversion method's result of such a kind does not answer
 * ToPrimitive, which goes on to the next method (§7.1.1.1 step 2.b.ii).
 */
export const IS_OBJECT: Readonly<Record<CarrierKind, boolean>> = {
  number: false,
  boolean: false,
  string: false,
  undefined: false,
  null: false,
  bigint: false,
  symbol: false,
  function: true,
  proxy: true,
  object: true,
};
/** The kinds of `kinds` whose values are objects. */
export const objectKinds = (kinds: readonly CarrierKind[]): readonly CarrierKind[] =>
  kinds.filter((kind) => IS_OBJECT[kind]);

/** The kinds ToObject (§7.1.18) answers for a value of one of `kinds`: a primitive's wrapper is an ordinary object. */
export const toObjectKinds = (kinds: readonly CarrierKind[]): readonly CarrierKind[] => [
  ...new Set(
    kinds
      .filter((kind) => kind !== "undefined" && kind !== "null")
      .map((kind): CarrierKind => (IS_OBJECT[kind] ? kind : "object")),
  ),
];

/**
 * How ToNumber (§7.1.4) answers each kind: the primitive unboxer (a number its payload, a Boolean 0/1, `undefined`
 * NaN, `null` 0), or (O2b) an object's ToPrimitive, whose string reads as a number. (F1b) A function's is its
 * ToPrimitive too: an own `valueOf` or `toString` may answer, and without one it is the source text, which reads as NaN.
 * (#8378) A BigInt's is the TypeError (§7.1.4 step 3): the ToNumeric sites, where a BigInt computes, take their own
 * helpers in a program that holds BigInts (`ir/dynamic/bigint-operators.ts`) and do not read `dyn.to_number`.
 * (#7934) A Symbol's is the TypeError at every such site (§7.1.4 step 2); `==` never converts one
 * (`dynamic-comparisons.ts`).
 */
export const TO_NUMBER_ARM: Readonly<Record<CarrierKind, "unbox" | "type-error" | "to-primitive">> = {
  number: "unbox",
  boolean: "unbox",
  string: "unbox",
  undefined: "unbox",
  null: "unbox",
  bigint: "type-error",
  symbol: "type-error",
  function: "to-primitive",
  proxy: "to-primitive",
  object: "to-primitive",
};

/**
 * (#7354 M1, B-tag) `Object.prototype.toString`'s tag for each kind (§20.1.3.6): `undefined` and `null` are named
 * before ToObject (steps 1-2), a primitive answers its wrapper's builtinTag, and an ordinary object "Object" ((#7354 G1)
 * "Error" where it has [[ErrorData]], step 9), its `@@toStringTag` reachable only by naming `Symbol`.
 */
export const OBJECT_TAG: Readonly<Record<CarrierKind, string>> = {
  number: "Number",
  boolean: "Boolean",
  string: "String",
  undefined: "Undefined",
  null: "Null",
  bigint: "BigInt",
  symbol: "Symbol",
  function: "Function",
  proxy: "Object",
  object: "Object",
};

/**
 * (#7354 O4, O3) How a member read (GetValue) and a member write (PutValue) take each receiver
 * kind: both ToObject the base, so `undefined` and `null` throw a TypeError; an object is the realm's [[Get]] or
 * [[Set]]; a primitive reaches only built-in prototypes (`builtin-prototype-keys.ts`), which no Prepared program can
 * obtain to change (M1, C1); (F1b) a function value is the realm's [[Get]] / [[Set]] on its closure, whose own `length` and `name` are read only.
 * (#8039) A proxy's is its handler's trap or its target's (`dynamic-proxy.ts`).
 */
export const MEMBER_ACCESS_ARM: Readonly<
  Record<CarrierKind, "type-error" | "object" | "primitive" | "function" | "proxy">
> = {
  number: "primitive",
  boolean: "primitive",
  string: "primitive",
  undefined: "type-error",
  null: "type-error",
  bigint: "primitive",
  symbol: "primitive",
  function: "function",
  proxy: "proxy",
  object: "object",
};

/** The kinds of `undefined` and `null`, which RequireObjectCoercible and ToObject refuse. */
export const isUncoercible = (kind: CarrierKind): boolean => MEMBER_ACCESS_ARM[kind] === "type-error";
/** The kinds the kernel's own-property roles serve: an ordinary object and a function object. */
export const isKernelObject = (kind: CarrierKind): boolean =>
  MEMBER_ACCESS_ARM[kind] === "object" || MEMBER_ACCESS_ARM[kind] === "function";

/**
 * (#7354 C2) Whether a kind's values are ordinary objects of the realm's layout: the kind whose member access is the
 * realm's ordinary [[Get]] / [[Set]] (`MEMBER_ACCESS_ARM` "object"). Their [[Prototype]] links are ordinary objects too
 * (`create-default`, `create-with-prototype`) up to the realm's Object.prototype, so only such an object can be linked
 * as [[Construct]]'s prototype, and only its chain is walked by `instanceof`. (#9401) One whose links come to a proxy
 * is of the proxy kind (`madeObjectKinds`).
 */
export const isOrdinaryObject = (kind: CarrierKind): boolean => MEMBER_ACCESS_ARM[kind] === "object";
/** (#7934) A Symbol, the one kind that is its own property key (ToPropertyKey, §7.1.19). */
export const isSymbolKind = (kind: CarrierKind): boolean => kind === "symbol";
/** The kinds of a property key, of the `admitted` ones. */
export const propertyKeyKinds = (admitted: readonly CarrierKind[]): readonly CarrierKind[] =>
  admitted.filter((kind) => kind === "string" || isSymbolKind(kind));

/**
 * What the dynamic-value legalization asks of a program's source (`src/ir/objects/source-plain-objects.ts` answers it in one
 * walk): whether it builds ordinary objects, so the object kind is admitted, (F1) whether it creates function values
 * (source closures, which the dispatcher calls), so the function kind is, (O2b) whether it names `Symbol`, the only
 * way to `@@toPrimitive` and `@@toStringTag`, (G1, #7350 B3a) the realm constructor families it names as values
 * (built-in function values; an Error constructor makes objects), (#7609) whether script code reads `this`, the
 * realm's global object: an ordinary object whose own properties the realm does not know (`identityOnly`), so the
 * realm's kernel aborts every query of them, and (#7561) the wrapper kinds whose objects it can obtain (`new X(…)`,
 * `X.prototype`): only such a program can hold a wrapper or change a wrapper prototype.
 * (#7580) The `Object` statics a value read may reach (`staticValues`).
 */
export interface ProgramObjects {
  readonly present: boolean;
  readonly functions: boolean;
  readonly namesSymbol: boolean;
  /**
   * (#8389, #9842) The well-known symbols the program may hold (`reachableSymbols`), and (#9774) those of @@replace and
   * @@split where a RegExp may have an `exec` or flags of the program's, which only their steps read. Under any other
   * one a property is as the realm made it ({@link reachesSymbol}).
   */
  readonly reachableSymbols: ReadonlySet<WellKnownSymbolName>;
  /** (#8109) The source spells `Symbol.iterator`, also where `namesSymbol` leaves out its isolated primordial use. */
  readonly iteratorKey?: true;
  /** (#8358) The source may hold an iterator object: it has a generator, or names what answers one. */
  readonly holdsIterators?: true;
  /** (#8397) The source may reach %Iterator%, by its name or as %IteratorPrototype%'s `constructor`. */
  readonly reachesIterator?: true;
  /** (#9436) The source may store through a setter of %IteratorPrototype%; elsewhere such a store aborts. */
  readonly storesIntoIterators?: true;
  /**
   * (#8589) The well-known symbols the source reads: each `Symbol.<name>` it spells, @@unscopables where a `with`
   * statement's HasBinding reads it (§9.1.1.2.1), (#8323) @@toPrimitive where it holds `Symbol` and Dates, and (#8791)
   * @@dispose and @@asyncDispose where it declares a resource or holds a disposable stack.
   */
  readonly symbolKeys?: ReadonlySet<WellKnownSymbolName>;
  /** (#8139) A sync generator delegates (`yield*`): a generator's `next` may answer its inner iterator's result. */
  readonly delegatesYield?: true;
  /** (#8167) A class has a heritage other than `null`: a constructor's [[Prototype]] may be a program function. */
  readonly derivedClasses?: true;
  /** (#8360) The source names `rawJSON`, so a value may be a raw JSON object. */
  readonly rawJson?: true;
  /**
   * The realm constructors whose object may take another constructor's `prototype`: (#8441) those a class names as its
   * heritage, whose object a `super(…)` makes, (#8593) those a `Reflect.construct` names as its target, and those
   * read as values where (#9040) a class extends a parameter or (#9280) one may be such a target, a proxy's or (#9097) a bound function's. (#9028)
   * But for the TypedArray constructors, which any program that holds the family constructs so.
   */
  readonly newTargetConstructors?: ReadonlySet<NamedConstructor>;
  readonly mathOwnProperties?: boolean;
  /** The constructor escapes and no call bypasses a static property read anywhere in this program. */
  readonly mutableObjectStatics?: boolean;
  readonly globalObject: boolean;
  /**
   * (#8551) The source reads the global object by a key it does not spell (`globalThis[name]`), so a value may be any
   * built-in a global names; {@link realmFamilies} then has the family of each.
   */
  readonly globalNames?: true;
  readonly argumentsObjects?: true;
  /**
   * The program may build a dispatcher argument list from an array-like, which the built-in caller's element read
   * serves (`listElementTest`): (#7979) it may call Reflect.apply or Reflect.construct (it reads either, or Reflect as
   * a value), whose CreateListFromArrayLike that is (`withArgumentList`); (#8316) it spreads arguments; (#8347) it holds the RegExp family and
   * spells a `replace` member whose call may pass a function replacement, whose captures are such a list
   * (`regexp-function-replace.ts`).
   */
  readonly argumentLists?: true;
  /** (#8547) The source may list every own key of an object: it reads `Reflect.ownKeys`, or Reflect as a value. */
  readonly listsOwnKeys?: true;
  /** (#9741) The source lists the own names of an object and reads a member by a computed key: `__proto__` may be one. */
  readonly readsListedNames?: true;
  /**
   * (#8972) An operation of the program queries every own key of a value: it lists them (`listsOwnKeys`) or copies its
   * properties (an object spread or rest, `Object.assign`, a keyed Promise combinator). The rows such a query can reach
   * are complete (`reachCompleteRows`), Function.prototype's with its @@hasInstance.
   */
  readonly queriesOwnKeys?: true;
  /**
   * (#8157) The source may read a property descriptor (`getOwnPropertyDescriptor` of `Object` or `Reflect`,
   * `Object.getOwnPropertyDescriptors`, called, read as a value or reached through an escaping `Object`): the read of
   * the realm's ones that answers an accessor's getter as a value. (#8651) `Object.getOwnPropertyDescriptors` lists
   * every own key too (`listsOwnKeys`); through an escaping `Object` alone, a list the realm may lack a key of aborts.
   */
  readonly readsDescriptors?: true;
  readonly realmFamilies: ReadonlySet<RealmFamily>;
  /** (#10059) The realm survey reaches a weak collection constructor. Map and Set alone need no private list. */
  readonly weakCollections?: true;
  /**
   * The constructors whose prototype the program can obtain (and change), by reading it or from an object ToObject
   * makes of a primitive.
   */
  readonly wrappers: ReadonlySet<PrimitiveObjectConstructor>;
  /**
   * (#7693) Whether a value of the program may be a String object, whose index keys are virtual (#7350 B3c): it obtains
   * String's wrappers. Holding String.prototype (`wrappers.has("String")`) does not tell: (#7661) the String methods the
   * realm runs hold it and make none.
   */
  readonly mayHoldStringObjects: boolean;
  readonly staticValues: ReadonlySet<string>;
  /** A function can create fresh records on each call. Ignore module initialization for this cost decision. */
  readonly localRecords?: true;
  /** Profitability only. Two sites can fix the outer and inner descriptors.
   * Each access must still prove both properties permanent at run time. */
  readonly mayFixNestedData?: true;
  /**
   * (#7557) The prototype methods held by name whose names the source spells (`hasOwnProperty`, `call`, …), but in the
   * object tag the front end folds (`Object.prototype.toString.call(v)`), which reads no member.
   */
  readonly prototypeMethodNames: ReadonlySet<string>;
  /**
   * (#7557) The names of the built-ins a value may be (`VALUE_BUILTIN_NAMES`) that the source reads as a value: spelled
   * anywhere but as the `m` of a call `x.m(…)`, which answers at its own site (`dynamicPrototypeMethodCall`), or of a
   * definition (`{ m: v }`, `x.m = v`). A function name alone counts only where an indirect read may recover that
   * method (#8449). (#8142) It also names the wrapper constructors (`String`, `Number`, `Boolean`) the source reads as a value
   * (`var S = String`, `[].map(String)`), which are held for the same reason (`dynamic-held-constructors.ts`).
   */
  readonly methodValues: ReadonlySet<string>;
  /**
   * (#8361) The names, of those `isGatedIteratorName` tells, of the methods the source may read off an iterator or
   * %Iterator%.
   */
  readonly lazyIteratorNames: ReadonlySet<string>;
  /** (#9545) The names of %RegExp%'s legacy statics that the source spells as a key or a text. */
  readonly regexpLegacyNames: ReadonlySet<string>;
  /**
   * (#7671) How a program that does not hold the root can leave an object without the `toString` its realm chain is
   * taken to end in: it deletes a property (a held built-in prototype's `toString`, whose objects carry their own
   * tag), calls the folded `Object.create`, (#8462) holds a literal's `__proto__: value`, whose object's chain may
   * not end at the root, or (#8211) changes one (`setsPrototypeOf`).
   */
  readonly deletes: boolean;
  readonly createsFromPrototype: boolean;
  /** (#9240) The program holds a module namespace object, whose exports a define may not change (`allowsChange`). */
  readonly moduleNamespaces?: true;
  /**
   * (#8211) Object's or Reflect's `setPrototypeOf`, or (#9372) a write of `__proto__`, may run: an object's [[Prototype]]
   * may not be the one it was made with.
   */
  readonly setsPrototypeOf: boolean;
  /** (#9722) The prototype of what a literal or a class makes may be a function or a proxy (`function-prototypes.ts`). */
  readonly linksFresh?: true;
  /** (#8423) The source spells `compile`: a conversion that runs program code may give a RegExp another matcher. */
  readonly recompilesRegExp?: true;
  /** (#8692) The source may name an object's `maxByteLength`, the option that makes a buffer resizable or growable (`dynamic-buffer.ts`). */
  readonly resizableBuffers?: true;
  /**
   * (#9757) A string or template literal holds a combining mark or a text that is not composed: localeCompare then composes
   * its strings first. In any other program (the text comes from a RegExp or from character codes) such a string ends it by name.
   */
  readonly spellsDecomposed?: true;
  /** (#9725) The source names a method that makes an immutable buffer, which every write asks for then. */
  readonly immutableBuffers?: true;
  /** (#8496) Every pattern the source gives `match` or `search` is a RegExp (`regexp-pattern-operands.ts`). */
  readonly onlyRegExpPatterns: boolean;
  /** (#4365) The source names the Test262 host's agent scheduler: an Atomics call may let its agents run first. */
  readonly schedulesAgents?: true;
  /** (#9327) The source names the entry that sets the watcher of rejections (`dynamic-host-callbacks.ts`). */
  readonly tracksRejections?: true;
  /** The embedding observes Promise creation, jobs and settlement. */
  readonly tracksPromiseHooks?: true;
  /** (#9540) The source names the entry that sets the async context (`dynamic-async-context.ts`). */
  readonly carriesAsyncContext?: true;
  /** (#9722) The program makes the host's object that emulates `undefined` (`dynamic-undefined-emulation.ts`). */
  readonly emulatesUndefined?: true;
  /** (#9157) The program runs as a command of its host, which it ends with an error status (`dynamic-command-failures.ts`). */
  readonly isCommand?: true;
  /** (#9257) The program may have a timer that its host waits for: it returns to the host, which enters it again. */
  readonly yieldsToHost?: true;
  /** (#9225) The source says that its agent's [[CanBlock]] is false: `Atomics.wait` throws. */
  readonly cannotBlock?: true;
  /** (#10122) The source names or takes the bytes of a shared buffer: they lie in a memory with other programs. */
  readonly sharesBytes?: true;
}

/**
 * (#7693) Whether ToObject may box a primitive into `wrapper`'s objects in the program (`undefined`: an object, which
 * ToObject does not box): a String object only where the program may hold String objects, since holding
 * String.prototype alone does not make one; any other wrapper where its prototype is held.
 */
export const canMakeWrapper = (objects: ProgramObjects, wrapper: PrimitiveObjectConstructor | undefined): boolean =>
  wrapper === undefined || (wrapper === "String" ? objects.mayHoldStringObjects : objects.wrappers.has(wrapper));

/**
 * (#7557) Whether a call through a value may reach a built-in, which the realm's built-in caller answers
 * (`dynamic-builtin-call.ts`), so the program has a dispatcher (`objects.functions`) and, where it has top-level code
 * to install it, the caller (`sharedBuiltinCaller`): the source spells a Function.prototype method held by name (every
 * `f.call(…)` reaches the realm's `call` through the dispatcher, (#7560) as `apply` and `bind` are reached), reads a
 * built-in's name as a value, names `Function`, whose prototype is callable, or (#7979) names `Reflect`: a call of one
 * of its functions that its site does not answer (`get`, `set`, …) is the caller's named abort, or (#8071) names
 * `Promise`, whose resolving functions the program calls as values, or (#8347) may build an argument list from an array-like
 * (`argumentLists`), which the dispatcher's list loop reads through the caller, (#8361) makes a lazy iterator, whose
 * `next` only the caller runs, or (#8602) names `Proxy`: the caller runs a proxy's [[Call]] and (#8254) a revocation
 * function.
 */
export const callsBuiltinsThroughValues = (objects: ProgramObjects): boolean =>
  FUNCTION_PROTOTYPE_METHODS.some((name) => objects.prototypeMethodNames.has(name)) ||
  objects.methodValues.size > 0 ||
  objects.realmFamilies.has("function") ||
  objects.realmFamilies.has("reflect") ||
  objects.realmFamilies.has("promise") ||
  holdsDisposableStacks(objects.realmFamilies) ||
  objects.realmFamilies.has("proxy") ||
  objects.realmFamilies.has("lazyIterator") ||
  objects.argumentLists === true;

/** (#8565, #8898) Whether `families` hold a disposable stack, whose disposal calls each resource's method. */
export const holdsDisposableStacks = (families: ReadonlySet<RealmFamily>): boolean =>
  DISPOSABLE_STACK_FAMILIES.some((family) => families.has(family));

/** Whether `families` hold generator objects, iterator objects of any kind, or (#8961) %Iterator% by its name. */
export const holdsIteratorFamily = (families: ReadonlySet<RealmFamily>): boolean =>
  families.has("generator") ||
  families.has("iterator") ||
  Object.values(ITERATOR_OBJECT_FAMILIES).some((family) => families.has(family));

/**
 * (#8109) Whether a value of the program may be iterated other than by the default array iterator: it spells
 * `Symbol.iterator` or names `Symbol` (the ways to an own or a program-defined `@@iterator`), or holds generator
 * objects, TypedArrays or iterator objects ((#8119) array, (#8126) Map and Set, (#8129) String iterators). Only then
 * do a for-of and an array pattern run the iteration's protocol steps (`dynamic-iterator-record.ts`).
 */
export const iteratesByProtocol = (
  objects: Pick<ProgramObjects, "namesSymbol" | "iteratorKey" | "realmFamilies">,
): boolean =>
  objects.namesSymbol ||
  objects.iteratorKey === true ||
  objects.realmFamilies.has("typedArray") ||
  holdsIteratorFamily(objects.realmFamilies);

/** The names whose accesses share functions: of a member read, and of a method that is called. */
export interface SharedNames {
  readonly reads: ReadonlySet<string>;
  readonly methods: ReadonlySet<string>;
}

/** (#7354 O2, O4) What the legalization of every function of one program asks of the whole program. */
export interface LegalizationProgram {
  /** (#9967) Only the source units of a single realm share its built-in call choices. */
  readonly sourceBuiltins?: () => SourceBuiltinCalls;
  /** Program-private call target and the retained lowering products that use it. */
  readonly propertyReadBase?: { readonly ref: IrFuncRef; readonly usedBy: WeakSet<IrFunction> };
  /** When known, all non-proxy object carriers outside the realm object hierarchy. */
  readonly objectCarriers?: () => readonly IrClassShape[];
  /** (#10199) The class of all structs, where an operator or a key may convert one (`sealed-method-holder.ts`). */
  readonly convertedStructs?: IrClassShape;
  /** (#7557) Module-init installs the realm's built-in caller; (#8720) without it a built-in reached by value aborts. */
  readonly sharedBuiltinCaller?: boolean;
  /** The native source realm can try a guarded read and write group. */
  readonly ownDataGroups?: boolean;
  /** What the program's source allows its objects (`source-plain-objects.ts`). */
  readonly objects: ProgramObjects;
  /** (#8624) A String.prototype method read off a string is the realm's (`pristine-prototypes.ts`). */
  readonly stringMethodsArePristine?: boolean;
  /** The flow proves the two predicates and their call properties unchanged. */
  readonly keepsOwnPropertyCalls?: boolean;
  /** (#9598) Every array is iterated by index, as the realm iterates it (`pristine-prototypes.ts`). */
  readonly arrayIterationIsRealms?: boolean;
  /** (#8624) No object of the program has a member of this name but the ones the realm made. */
  readonly memberIsRealms?: (name: string) => boolean;
  /** Whether the program reads a catch binding (not only rethrows it): a value thrown here is read back as dynamic. */
  readonly catches: boolean;
  /**
   * (#7350 B3e) The entry's native radix formatter (`formatter-support.ts`), which Number.prototype.toString calls for a
   * radix other than 10. Where it is absent such a call refuses with "Number.prototype.toString(radix) outside a source
   * program" (`number-to-string-radix.ts`).
   */
  readonly numberFormatRadix?: IrFuncRef;
  /**
   * (#7777) A conversion site calls its OrdinaryToPrimitive variant's helper symbol, which the program lifts one
   * function for (`src/ir/objects/shared-functions.ts`). Else a site writes the algorithm in place.
   */
  readonly sharedToPrimitive?: boolean;
  /** (#9600) The names whose accesses the sites share functions for (`dynamic-shared-named-access.ts`); none if left out. */
  readonly sharedNames?: SharedNames;
  /**
   * (#7844) Some callable observes new.target, so [[Construct]] records its callee (`dynamicConstruct`): a class,
   * whose [[Call]] throws without the record, or a function that reads it (`source-program-facts.ts`,
   * `receiverBindings`).
   */
  readonly observesNewTarget?: boolean;
  /** (#8853) The build leaves the source text of functions out (`omitFunctionSource`). */
  readonly omitsFunctionSource?: boolean;
  /** (#8781) The program makes realms (`realm/realm-entry.ts`): a value may be another realm's. */
  readonly makesRealms?: boolean;
  /** (#9218) The function of the texts it gives other realms as code (`realm/realm-code-text.ts`). */
  readonly realmCode?: IrFuncRef;
  /** (#9190) The build guards computed keys (`CompileOptions.guardKeys`). */
  readonly guardsKeys?: boolean;
  /** (#9262) The build freezes the built-ins (`CompileOptions.freezeBuiltIns`). */
  readonly freezesBuiltIns?: boolean;
}

/** A program that builds no ordinary object. */
export const NO_OBJECTS: ProgramObjects = Object.freeze({
  present: false,
  functions: false,
  namesSymbol: false,
  globalObject: false,
  realmFamilies: new Set<RealmFamily>(),
  wrappers: new Set<PrimitiveObjectConstructor>(),
  mayHoldStringObjects: false,
  onlyRegExpPatterns: false,
  reachableSymbols: new Set<WellKnownSymbolName>(),
  staticValues: new Set<string>(),
  prototypeMethodNames: new Set<string>(),
  methodValues: new Set<string>(),
  lazyIteratorNames: new Set<string>(),
  regexpLegacyNames: new Set<string>(),
  deletes: false,
  createsFromPrototype: false,
  setsPrototypeOf: false,
});

/**
 * (#7354 G1) Whether a value of the program may be a member of the realm family `family` (`realm-family-bodies.ts`):
 * it names one of its constructors, or, for the Error family, reads a catch binding, the one way a realm error becomes
 * a value. The realm then holds the family (`native-realm-requirements.ts`); the Error family's prototypes the program
 * can read and write.
 */
export const holdsFamily = (program: Pick<LegalizationProgram, "objects" | "catches">, family: RealmFamily): boolean =>
  (family === "error" && program.catches) || program.objects.realmFamilies.has(family);
/** The realm families besides {@link FUNCTION_KINDS} that reach a constructor under another ({@link holdsOtherFunctionPrototypes}). */
const CONSTRUCTOR_PARENT_FAMILIES = ["error", "promise", "typedArray"] as const;
/**
 * (#8368) Whether the program can hold a function whose [[Prototype]] is not %Function.prototype%: one of
 * {@link FUNCTION_KINDS}, whose constructors' is %Function%; a derived class's constructor; an Error constructor
 * (%Error%, §20.5.6.2), which a caught error or a promise's rejection reaches too; a TypedArray's (%TypedArray%, §23.2.6);
 * (#9020) one that it gave another.
 */
export const holdsOtherFunctionPrototypes = (program: LegalizationProgram): boolean =>
  program.objects.derivedClasses === true ||
  program.objects.setsPrototypeOf ||
  [...FUNCTION_KINDS.map(({ family }) => family), ...CONSTRUCTOR_PARENT_FAMILIES].some((family) =>
    holdsFamily(program, family),
  );
/** (#8119) Whether the program holds %IteratorPrototype%, which is on every iterator family's chain. */
export const holdsIteratorPrototype = (program: LegalizationProgram): boolean =>
  holdsIteratorFamily(program.objects.realmFamilies);
/** (#8395) Whether the program can reach the symbol `name`, and so give an object a property of its own under it. */
export const reachesSymbol = (objects: Pick<ProgramObjects, "reachableSymbols">, name: WellKnownSymbolName): boolean =>
  objects.reachableSymbols.has(name);
/** (#8589) Whether the source reads the well-known symbol `name` (`symbolKeys`). */
export const readsSymbolKey = (objects: Pick<ProgramObjects, "symbolKeys">, name: WellKnownSymbolName): boolean =>
  objects.symbolKeys?.has(name) === true;

/**
 * (#8358) Whether a call of the program may reach %IteratorPrototype%'s own functions: it holds the object, and not only
 * for the iterators the realm makes and drops itself (`new Set([1])`).
 */
export const reachesIteratorPrototype = (program: LegalizationProgram): boolean =>
  program.objects.holdsIterators === true && holdsIteratorPrototype(program);
/** (#8397) Whether a call of the program may reach %Iterator%, which the realm holds with %IteratorPrototype%. */
export const reachesIteratorConstructor = (program: LegalizationProgram): boolean =>
  program.objects.reachesIterator === true && holdsIteratorPrototype(program);
/** (#9249) Whether a store of the program may run a setter of %IteratorPrototype%. */
export const reachesIteratorSetters = (program: LegalizationProgram): boolean =>
  program.objects.storesIntoIterators === true && holdsIteratorPrototype(program);
/**
 * (#8037) Whether the program names `Symbol` without holding the realm's: the name is a binding of its own. Such a
 * program holds no Symbol value, so its objects convert as in any program without Symbols (#8880). What still asks this
 * is stricter than it has to be.
 */
export const namesUnheldSymbol = (objects: Pick<ProgramObjects, "namesSymbol" | "realmFamilies">): boolean =>
  objects.namesSymbol && !objects.realmFamilies.has("symbol");
/**
 * (#8781) Whether a value of the program may belong to another realm, whose built-ins only that realm's copies of the
 * kernel and of the routed functions know (`backend/wasmgc/program/realm-copies.ts`).
 */
export const crossesRealms = (program: LegalizationProgram): boolean => program.makesRealms === true;
/** (#8585) Whether a site calls the shared function of an algorithm that converts objects. */
export const sharesConverting = (program: LegalizationProgram): boolean => program.sharedToPrimitive === true;
/** (#7709) Whether the realm of `program` holds a realm plain object (`Math`, `console`), whose tag is its own. */
export const holdsRealmObject = (program: LegalizationProgram): boolean =>
  REALM_OBJECT_ROWS.some(({ family }) => holdsFamily(program, family));

/**
 * (#9756) Whether a function of the program may inherit from a proxy: a class that extends one, or a changed prototype.
 * Such a function answers the tests of both kinds, and the proxy's comes first.
 */
export const linksFunctionsToProxies = (program: LegalizationProgram): boolean =>
  holdsFamily(program, "proxy") && (program.objects.setsPrototypeOf || program.objects.derivedClasses === true);
const PROXY_FIRST: readonly CarrierKind[] = ["proxy", ...KIND_ORDER.filter((kind) => kind !== "proxy")];

/**
 * The kinds a value of a program may be: the object kind only where the program builds objects or (#7354 G1) may hold
 * an error, (#7561) a wrapper, (#7352) an array, (#7574) the realm's root or (#7709) a realm plain object, which are
 * ordinary objects, (F1) the function kind only where it creates function values or (G1) may hold a built-in one (a
 * realm constructor, an error's methods), and (#7732, #7934) a family primitive's kind only where it holds the family:
 * `BigInt(…)` is a BigInt's one producer, and `Symbol(…)` or a well-known symbol read off `Symbol` a Symbol's.
 */
export function admittedKinds(program: LegalizationProgram): readonly CarrierKind[] {
  const builtins = holdsFamily(program, "error") || program.objects.realmFamilies.size > 0;
  return (linksFunctionsToProxies(program) ? PROXY_FIRST : KIND_ORDER).filter(
    (kind) =>
      (kind !== "object" ||
        program.objects.present ||
        holdsFamily(program, "error") ||
        holdsFamily(program, "array") ||
        holdsFamily(program, "date") ||
        holdsFamily(program, "buffer") ||
        holdsRealmObject(program) ||
        holdsFamily(program, "regexp") ||
        holdsFamily(program, "collection") ||
        holdsFamily(program, "weakHolder") ||
        holdsFamily(program, "generator") ||
        holdsFamily(program, "promise") ||
        holdsDisposableStacks(program.objects.realmFamilies) ||
        holdsFamily(program, "iterator") ||
        holdsFamily(program, "object") ||
        program.objects.wrappers.size > 0) &&
      (kind !== "function" || program.objects.functions || builtins) &&
      (!isFamilyPrimitive(kind) || holdsFamily(program, kind)) &&
      (kind !== "proxy" || holdsFamily(program, "proxy")),
  );
}

/**
 * The kinds of a value that was made as an ordinary object or (#9756) a function: (#9401) where the program may give it a
 * proxy or (#9722) an object a function as its prototype, that makes it a value of the proxy kind, at any time after.
 */
export const madeObjectKinds = ({ objects }: Pick<LegalizationProgram, "objects">): readonly CarrierKind[] =>
  (objects.setsPrototypeOf || objects.linksFresh) && objects.realmFamilies.has("proxy")
    ? ["proxy", "object"]
    : ["object"];
export const madeFunctionKinds = (program: LegalizationProgram): readonly CarrierKind[] =>
  linksFunctionsToProxies(program) ? ["proxy", "function"] : ["function"];

/**
 * (#7354 M1, C2) The one answer to "which kind does the carrier hold `value` as". Without `boxTag`, `value` is in
 * carrier form (the coercion and throw rules); with it, `value` is the operand of a box to the dynamic value with that
 * tag refinement (the box arm, and the kind a box proves to the chains). The rules, in order: a Boolean (its tag or
 * `js.boolean.box`), `null` (its tag or the null constant, the carrier's null reference), (#7579) an array literal's
 * call (an object, though typed the dynamic value), (#7609) the global object (an object), the dynamic value itself, a
 * native string (its own payload), a number (an f64 or `js.number.box`), (#7354 O2) the ordinary object
 * `js.object.create-default` or (#8463) `create-null` answered (the latter whatever its tag: a module's namespace holds it
 * as an externref) and (#9209) a new promise, (L0a) the carrier the realm's `js.object.get` or a promise's result answered,
 * (#7354 Fa)
 * a function value (a packed callable, or (F1b) the dynamic value under the Function tag a declaration's home holds),
 * or, through a coercion or the function-value projection, its operand's kind. Any other value has none.
 */
export function carrierKindOf(
  value: IrValueId,
  types: ReadonlyMap<IrValueId, IrType>,
  definitions: ReadonlyMap<IrValueId, IrInstr>,
  boxTag?: TagId,
): "dynamic" | CarrierKind | undefined {
  const type = types.get(value);
  const definition = definitions.get(value);
  const produced = (id: IntrinsicId) => definition?.kind === "intrinsic" && definition.id === id;
  if (boxTag === JS_TAG_IDS.Boolean || produced("js.boolean.box")) return "boolean";
  if (boxTag === JS_TAG_IDS.Null || (definition?.kind === "const" && definition.value.kind === "null")) return "null";
  if (isArrayLiteralCall(definition) || definition?.kind === "dyn.global_object") return "object";
  if (type?.kind === "dynamic") return type.tag === JS_TAG_IDS.Function ? "function" : "dynamic";
  if (type?.kind === "string") return type.kind;
  // (#8948) A sealed instance is an object. A nullable reference to one, and what its slot holds on the carrier, is any value.
  if (type?.kind === "class") return "object";
  if (type && isInstanceViewed(type)) return "dynamic";
  // (#9151) So is what a vector of carriers holds.
  const isStored = definition?.kind === "class.get" || definition?.kind === "vec.get";
  if (isStored && type?.kind === "val" && type.val.kind !== "f64") return "dynamic";
  if (type?.kind === "callable") return "function";
  if ((type?.kind === "val" && type.val.kind === "f64") || produced("js.number.box")) return "number";
  const feature =
    definition?.kind === "call" ? irOrdinaryObjectCallableDeclaration(definition.target)?.feature : undefined;
  if (
    feature === "js.object.create-default" ||
    feature === "js.object.create-null" ||
    feature === "js.object.create-error" ||
    feature === "js.object.create-promise"
  )
    return "object";
  // (#7354 L0a) The realm's [[Get]] answers a carrier of any kind: the dynamic value itself.
  if (
    feature === "js.object.get" ||
    feature === "js.object.promise-result" ||
    feature === "js.object.get-index" ||
    feature === "js.object.dense-element" ||
    feature === "js.object.scan-ascii-word" ||
    feature === "js.object.try-ascii-word-entry" ||
    feature === "js.object.date-iso-string" ||
    feature === "js.object.date-part-text" ||
    feature === "js.object.date-locale-text" ||
    feature === "js.object.try-element-field-read" ||
    feature === "js.object.try-array-backward-mask-scan" ||
    feature === "js.object.try-cursor-slice-advance" ||
    feature === "js.object.try-array-tail-read"
  )
    return "dynamic";
  // (#8400) So is the string a realm function makes (`escape`, `encodeURI`); a number has its kind by type, above.
  if (Object.values(REALM_STRING_FUNCTIONS).some((contract) => contract === feature)) return "dynamic";
  const projected = functionValueOperand(definition);
  if (projected !== undefined) return carrierKindOf(projected, types, definitions);
  return definition?.kind === "coerce.to_externref" ? carrierKindOf(definition.value, types, definitions) : undefined;
}
