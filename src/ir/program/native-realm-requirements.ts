// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ARRAY_CREATIONS } from "../../shared/contracts/array-literals.js";
import { CONSOLE_METHODS } from "../../shared/contracts/console-output.js";
import { occurrencesOfKind } from "./native-string-value-demands.js";
import {
  type PrimitiveObjectConstructor,
  primitiveObjectSelector,
} from "../../runtime/contracts/primitive-object-constructors.js";
import { SIZED_COLLECTIONS, collectionSizeGetterId } from "../../shared/contracts/keyed-collections.js";
import { DISPOSABLE_STACKS } from "../../shared/contracts/disposable-stacks.js";
import { COLLECTION_CARRIED } from "../../shared/contracts/weak-holders.js";
import { DATE_NOW_ID } from "../../shared/contracts/date-now.js";
import { ITERATOR_ID, ITERATOR_PROTOTYPE_ACCESSOR_IDS } from "../../shared/contracts/iterator-members.js";
import {
  ASYNC_GENERATOR_FUNCTIONS,
  AWAIT_FUNCTIONS,
  KEYED_ELEMENT_FUNCTIONS,
  PROMISE_ABSTRACT_FUNCTIONS,
} from "../../shared/contracts/promise-members.js";
import { SPECIES_CONSTRUCTORS, speciesGetterId } from "../../shared/contracts/realm-species.js";
import { WELL_KNOWN_SYMBOL_IDS } from "../../runtime/contracts/well-known-symbols.js";
import { REGEXP_SYMBOL_METHODS } from "../../runtime/contracts/regexp-symbol-methods.js";
import {
  BIGINT_ARRAY_CONSTRUCTORS,
  GLOBAL_NAME_PROPERTIES,
  GLOBALS_HELD_UNSTORED,
  HELD_GLOBALS,
  isObjectPrototypeName,
  OBJECT_PROTOTYPE_ACCESSOR_KEYS,
  realmGlobalMayHold,
  STANDALONE_GLOBAL_NAMES,
} from "./builtin-prototype-keys.js";
import type { IrModuleInitPlan } from "./startup.js";
import type { GlobalObjectKeys } from "../../shared/contracts/provided-global-name.js";
import { DATE_UTC_ID } from "../../shared/contracts/date-utc.js";
import { DATE_CONTRACTS, DATE_TIME_METHODS, DATE_TO_STRING_METHOD } from "../../shared/contracts/date-components.js";
import { REALM_MATH_ALGORITHMS } from "../../shared/contracts/math-methods.js";
import {
  ANNEX_B_STRING_FUNCTION_NAMES,
  NUMBER_STRING_FUNCTION_NAMES,
  URI_FUNCTION_NAMES,
} from "../../shared/contracts/realm-string-functions.js";
import { URI_FUNCTION_CONTRACTS } from "./realm-string-function-contracts.js";
import {
  BUFFER_BIGINT_CONTRACTS,
  BUFFER_CREATION,
  BUFFER_CONTRACTS,
  BIGINT_ARRAY_CONTRACTS,
  BIGINT_ARRAY_IDS,
  BIGINT_ARRAY_PROTOTYPE_ID,
  SHARED_BUFFER_CREATION,
  SHARED_BUFFER_CONTRACTS,
  SHARED_BUFFER_RESIZE_CONTRACTS,
  SHARED_MEMORY_CONTRACTS,
  TYPED_ARRAY_CONTRACTS,
  BUFFER_RESIZE_CONTRACTS,
  BUFFER_TRANSFER_CONTRACTS,
  IMMUTABLE_BUFFER_CONTRACTS,
  NAMED_BUFFER_ACCESSORS,
  bufferGetterIds,
  type BufferAccessorOwner,
  TYPED_ARRAY_BASE_IDS,
  TYPED_ARRAY_ID,
  TYPED_ARRAY_PROTOTYPE_ID,
  TYPED_ARRAY_ROW_IDS,
  DATE_ID,
  DATE_PROTOTYPE_ID,
  REGEXP_ID,
  REGEXP_WITHOUT_STATICS_SELECTOR,
  REGEXP_PROTOTYPE_ID,
  REGEXP_GETTER_IDS,
  BIGINT_ID,
  BIGINT_STATICS,
  PROTO_GETTER_ID,
  PROTO_SETTER_ID,
  SYMBOL_DESCRIPTION_GETTER_ID,
  SYMBOL_ID,
  GLOBAL_NAMES_SELECTOR,
  SYMBOL_PROTOTYPE_ID,
  SYMBOL_TO_PRIMITIVE_ID,
  GLOBAL_OBJECT_ID,
  MATH_ID,
  MATH_OWN_PROPERTIES_SELECTOR,
  MUTABLE_OBJECT_SELECTOR,
  OBJECT_STATIC_NAMES,
  NATIVE_ERROR_CONSTRUCTORS,
  NATIVE_OBJECT_PROTOTYPE_CONVERSIONS,
  ERROR_IS_ERROR,
  NATIVE_PROTOTYPE_METHODS,
  NATIVE_REALM_CATALOG,
  NATIVE_INTRINSIC_SELECTORS,
  NATIVE_VALUE_INTRINSICS,
  NATIVE_WRAPPER_CONSTRUCTORS,
  REGEXP_MATCH_CONTRACTS,
  ASYNC_FUNCTION_PROTOTYPE_ID,
  ASYNC_GENERATOR_FUNCTION_PROTOTYPE_ID,
  ASYNC_GENERATOR_METHOD_IDS,
  ASYNC_GENERATOR_PROTOTYPE_ID,
  ASYNC_ITERATOR_PROTOTYPE_ID,
  ASYNC_ITERATOR_PROTOTYPE_ITERATOR_ID,
  GENERATOR_FUNCTION_PROTOTYPE_ID,
  GLOBAL_FUNCTION_IDS,
  GLOBAL_NUMBER_PREDICATES,
  GENERATOR_METHOD_IDS,
  GENERATOR_OBJECT_IDS,
  DEFAULT_ITERATORS,
  iteratorNextId,
  ITERATOR_METHOD_IDS,
  lazyIteratorIds,
  ITERATOR_PROTOTYPE_ID,
  ITERATOR_PROTOTYPE_ITERATOR_ID,
  SPELLED_SYMBOL_KEYED_VALUES,
  STRING_ITERATOR_ID,
  type RaisedErrorName,
  SINGLY_HELD_PROTOTYPE_METHODS,
  COMPLETE_ROW_VALUES,
  completeRow,
  modelledRow,
  realmMethodId,
  type NativeRealmIntrinsic,
  type NativeRealmProperty,
  type UnheldKeys,
  intrinsicId,
  UNHELD_ACCESS,
} from "../../runtime/contracts/native-realm-catalog.js";
import { REGEXP_LEGACY_STATIC_IDS } from "../../runtime/contracts/realm-regexp-legacy.js";
import {
  ERROR_CAPTURE_STACK_TRACE_ID,
  ERROR_STACK,
  ERROR_STACK_GETTER_ID,
  ERROR_STACK_SETTER_ID,
  ERROR_PREPARE_STACK_TRACE,
} from "../../runtime/contracts/realm-error-family.js";
import { withErrorExtensions } from "../../runtime/contracts/realm-error-stack.js";
import { unstoredOwnKeys } from "../../runtime/contracts/realm-own-misses.js";
import {
  ERROR_ID,
  ERROR_IS_ERROR_ID,
  ERROR_TO_STRING_ID,
  FUNCTION_PROTOTYPE_ID,
  IS_ARRAY_ID,
  ITERATOR_OBJECTS,
  ITERATOR_OBJECT_KINDS,
  LAZY_ITERATOR_KINDS,
  LAZY_ITERATOR_OBJECTS,
  OBJECT_PROTOTYPE_ID,
  REALM_OBJECT_ROWS,
  iteratorPrototypeId,
  objectPrototypeConversion,
  objectPrototypeMethodId,
  HELD_V8_ERROR_KEYS,
  V8_ERROR_KEYS,
  heldFunctionConstructors,
  type IteratorObjectKind,
} from "./builtin-prototype-keys.js";
import type { IrUnitId } from "../../shared/contracts/ir-identity.js";
import { forEachInstrDeep, type IrInstrCall } from "../core/nodes.js";
import {
  ORDINARY_OBJECT_RUNTIME_FEATURES,
  OWN_KEY_LIST_CONTRACTS,
  WHOLE_KEY_LIST_CONTRACTS,
  STRING_KEY_LISTS,
} from "../runtime/contracts/manifest.js";
import { irNumberConversionCallableDeclaration } from "../runtime/number-conversion-callable.js";
import { nativeAsyncCallMismatch } from "../runtime/native-async-callables.js";
import { preparedValueTypes } from "./prepared-value-types.js";
import { freezePreparedIrValue, preparedIrDataMismatch } from "./data.js";
import { issuedPacks } from "./issued-packs.js";
import type { AskedKeys, PreparedIrProgram, PreparedIrProgramRuntimeProjection } from "./prepared-contracts.js";
import {
  deriveNativeObjectAccessRequirements,
  assertNativeObjectAccessRequirementsCurrent,
  type NativeObjectAccessRequirements,
} from "./native-object-access-requirements.js";
import {
  planNativeSourceClosureRequirements,
  type NativeSourceClosureRequirements,
} from "./native-source-closure-requirements.js";

export interface NativeRealmDescription {
  readonly key: string;
  readonly catalog: typeof NATIVE_REALM_CATALOG;
  readonly sourceUnits: readonly IrUnitId[];
  /** (#8670) The object operations the realm provides, once each, in the order of their first use. */
  readonly features: readonly Use["feature"][];
  /** (#8670) The selectors `js.object.intrinsic` is called with, once each. */
  readonly intrinsicSelectors: readonly number[];
  /**
   * The values the realm holds beyond its bootstrap pair, in `NATIVE_VALUE_INTRINSICS` order: (#7354 P1) the
   * Object.prototype methods where the program reads one ([[Get]] of its name, or the method itself), none otherwise,
   * since no other read can reach one; (#7354 G1, #7350 B3a) the families the program uses ({@link heldFamilies});
   * (#7609) the global object where the program reads it. All but the global object are function values.
   */
  readonly intrinsics: readonly string[];
  /**
   * (#7489) Whether the realm seeds %Function.prototype%'s `caller` / `arguments` accessors: where some [[Get]],
   * [[Set]] or HasProperty use can name one (its key, or a key not known at compile time). No other read reaches
   * them: no Prepared program obtains %Function.prototype% itself.
   */
  readonly restrictedFunctionAccessors: boolean;
  /** (#8547) The held rows the realm holds with every own property (`completeRow`), where a query lists their keys. */
  readonly completeRows?: readonly string[];
  /** (#9105) Whether the program spells V8's hook `Error.prepareStackTrace`: the realm then runs what it sets. */
  readonly preparesStackTrace?: true;
  /** (#8718) The held global object's own keys at the start. */
  readonly globalKeys?: GlobalObjectKeys;
  readonly unavailable: readonly { readonly id: string; readonly role: string }[];
  readonly completionScope: "native-realm-bootstrap";
}
export interface NativeRealmRequirements {
  readonly program: PreparedIrProgram;
  readonly projection: PreparedIrProgramRuntimeProjection;
  readonly source?: NativeSourceClosureRequirements;
  /** Actual source descriptor demands. Catalog descriptors never enter this occurrence census. */
  readonly access: NativeObjectAccessRequirements;
  readonly description: NativeRealmDescription;
}
const realmPacks = issuedPacks<NativeRealmRequirements>(() => fail("unissued, copied or detached realm requirements"));
function fail(detail: string): never {
  throw Error("native realm requirements: " + detail);
}
function same(a: unknown, b: unknown, detail: string): void {
  if (preparedIrDataMismatch(a, b) !== undefined) fail(detail);
}
interface NumberCallRow {
  readonly call: IrInstrCall;
  readonly declaration: NonNullable<ReturnType<typeof irNumberConversionCallableDeclaration>>;
}
/** Whether the program calls a Number conversion, each checked against its declaration and across the projection. */
function convertsNumbers(access: NativeObjectAccessRequirements): boolean {
  const { demands } = access;
  // One pass groups the Number conversion calls by owner and view, so the derivation is linear in the occurrences
  // rather than owners × occurrences.
  const calls = new Map<string, NumberCallRow[]>();
  const callKey = (unitId: IrUnitId, view: string) => JSON.stringify([unitId, view]);
  for (const { bufferIndex, instruction: call } of occurrencesOfKind(demands, ["call"])) {
    const declaration = irNumberConversionCallableDeclaration(call.target);
    if (!declaration) continue;
    const region = demands.buffers[bufferIndex]!;
    const key = callKey(region.ownerUnitId, region.view);
    const entry = { call, declaration };
    const rows = calls.get(key);
    if (rows) rows.push(entry);
    else calls.set(key, [entry]);
  }
  for (const owner of demands.owners) {
    const rows = (view: "program" | "projection") => {
      const found = calls.get(callKey(owner.unitId, view)) ?? [];
      if (!found.length) return found;
      const types = preparedValueTypes(view === "program" ? owner.programFunction : owner.projectedFunction);
      for (const { call, declaration } of found) {
        const mismatch = nativeAsyncCallMismatch(call, declaration, types);
        if (mismatch) fail("noncanonical Number callable: " + mismatch);
      }
      return found;
    };
    const semantic = rows("program"),
      projected = rows("projection");
    if (semantic.length !== projected.length) fail("Number semantic/projection population differs");
    projected.forEach((row, index) => {
      const original = semantic[index]!;
      same(row.call.target.binding, original.call.target.binding, "Number binding differs across projection");
      same(row.call.site, original.call.site, "Number source site differs across projection");
    });
  }
  return calls.size > 0;
}
type Use = NativeObjectAccessRequirements["uses"][number];
/** The selector of `use`, if it is a call of `js.object.intrinsic`. */
const selectorOf = ({ feature, selector }: Use): number | undefined =>
  feature === "js.object.intrinsic" ? selector : undefined;
/** (#7354 G1) The catalog id `js.object.intrinsic` answers for `use`, if `use` is a call of it. */
const intrinsicOf = (use: Use): string | undefined => {
  const selector = selectorOf(use);
  return selector === undefined ? undefined : NATIVE_INTRINSIC_SELECTORS[selector];
};
/**
 * (#7354 P1, #7557) The prototype methods held by name (`NATIVE_PROTOTYPE_METHODS`) in the groups a realm holds
 * together, by name and catalog id: (#7560) each of `SINGLY_HELD_PROTOTYPE_METHODS` alone, a prototype's others as one.
 */
const PROTOTYPE_METHODS: readonly { readonly names: readonly string[]; readonly ids: readonly string[] }[] = [
  ...Object.entries(NATIVE_PROTOTYPE_METHODS).flatMap(([parent, names]) =>
    [
      names.filter((name) => !SINGLY_HELD_PROTOTYPE_METHODS.has(name)),
      ...names.filter((name) => SINGLY_HELD_PROTOTYPE_METHODS.has(name)).map((name) => [name]),
    ].map((group: readonly string[]) => ({ names: group, ids: group.map((name) => realmMethodId(parent, name)) })),
  ),
  // (#9155) The built-in caller's rungs name both; a key the source builds finds no rung.
  { names: [], ids: [PROTO_GETTER_ID, PROTO_SETTER_ID] },
];
/**
 * (#7354 P1, #7557) The prototype methods the realm holds: a group's all where some use names one of them, by a
 * constant key or as the method itself, since no other read can reach one.
 */
const heldPrototypeMethods = (uses: readonly Use[]): readonly string[] => {
  const keys = new Set(uses.map(({ constantKey }) => constantKey));
  const intrinsics = new Set(uses.map(intrinsicOf));
  return PROTOTYPE_METHODS.flatMap(({ names, ids }) =>
    ids.some((id) => intrinsics.has(id)) || names.some((name) => keys.has(name)) ? ids : [],
  );
};
/**
 * The contracts that can raise each error beyond TypeError: (#7350 B3e) a RangeError's creation and (#7715) a match
 * past the VM's step budget, whose VM a read of the flags holds too, though every match after it may abort; (#7699) a
 * SyntaxError, a constructed RegExp's invalid flags or pattern.
 */
const RAISING_FEATURES: Readonly<Record<RaisedErrorName, ReadonlySet<string>>> = {
  RangeError: new Set(["js.object.create-range-error", "js.object.regexp-global", ...REGEXP_MATCH_CONTRACTS]),
  SyntaxError: new Set(["js.object.construct-regexp"]),
};
/**
 * The errors the program raises beyond TypeError, in `NATIVE_ERROR_TAGS` order: only these does the realm reserve a
 * constructor for and, where the Error family is held, pin.
 */
export const raisedErrors = (features: readonly Use["feature"][]): readonly RaisedErrorName[] =>
  (Object.keys(RAISING_FEATURES) as RaisedErrorName[]).filter((name) =>
    features.some((feature) => RAISING_FEATURES[name].has(feature)),
  );
/** (#7489) The keys of %Function.prototype%'s restricted accessors, and the uses whose key can name one. */
const RESTRICTED_FUNCTION_KEYS: readonly (string | undefined)[] = ["caller", "arguments", undefined];
const CHAIN_FEATURES: ReadonlySet<string> = new Set([
  "js.object.get",
  "js.object.set",
  "js.object.set-primitive",
  "js.object.has",
  "js.object.unheld",
]);
const readsRestrictedFunctionKey = (use: Use): boolean =>
  CHAIN_FEATURES.has(use.feature) && RESTRICTED_FUNCTION_KEYS.includes(use.constantKey);
/** Whether some function of `program` binds a caught value: the one way a thrown error becomes a program value. */
function bindsCaughtValue(program: PreparedIrProgram): boolean {
  let binds = false;
  for (const fn of program.ir.functions)
    for (const block of fn.blocks)
      for (const root of block.instrs)
        forEachInstrDeep(root, (instr) => {
          if (instr.kind === "try" && (instr.catchClause?.payloadSlot ?? -1) >= 0) binds = true;
        });
  return binds;
}
/** (#8038) Whether the program owns a generator, whose factory creates a generator object. */
const ownsGenerator = (program: PreparedIrProgram): boolean =>
  program.ir.functions.some((fn) => fn.asyncPlan?.kind === "generator");
/** What every iterator family brings: (#8358) %IteratorPrototype% with the functions of its accessors, %Iterator%. */
const ITERATOR_BASE = [ITERATOR_PROTOTYPE_ID, ITERATOR_ID, ...ITERATOR_PROTOTYPE_ACCESSOR_IDS];
const GENERATOR_IDS = [
  ...ITERATOR_BASE,
  ...GENERATOR_OBJECT_IDS,
  GENERATOR_FUNCTION_PROTOTYPE_ID,
  ...GENERATOR_METHOD_IDS,
];
/** (#8114, #8126) An iterator object family's own ids: its prototype with `next`. */
const iteratorObjectIds = (kind: IteratorObjectKind) => [iteratorPrototypeId(kind), iteratorNextId(kind)];
/**
 * (#7354 G1, #7350 B3a) A family the realm can hold: its members (`NATIVE_VALUE_INTRINSICS` ids), the contracts that
 * use it, what it brings once used (`base`), what else makes it used (`implied`), (#7561) the members the uses
 * pin beyond those the IR reads by selector (`pinned`), and (#7352) the members of another family its own algorithms
 * throw, held where that family is (`throws`); (#8571) and the family whose base and pinned members it holds too
 * (`brought`).
 */
interface HeldFamily {
  readonly members: readonly string[];
  readonly contracts: ReadonlySet<string>;
  readonly base: readonly string[];
  readonly implied?: (program: PreparedIrProgram) => boolean;
  readonly pinned?: (uses: readonly Use[], named: ReadonlySet<string>) => readonly string[];
  readonly throws?: readonly string[];
  readonly brought?: HeldFamily;
}
/**
 * (#7561) The contracts whose key may be computed at run time (`hasOwnProperty`, `getOwnPropertyDescriptor`,
 * `defineProperty` take it through ToPropertyKey). Every other key-taking contract has a constant key, or reads only
 * enumerable keys, which no wrapper prototype member is (tests/issue-7561-wrappers.test.ts lists them), or (#7579) is
 * a member access with a computed key, whose chain miss on a member the realm left out is the run-time abort
 * ((#7692) `js.object.unheld`, `computedAccess`).
 */
export const COMPUTED_KEY_CONTRACTS: ReadonlySet<string> = new Set([
  "js.object.has-own",
  "js.object.own-descriptor",
  "js.object.descriptor-define",
  "js.object.define-element-data",
  "js.object.reflect-array-length",
]);
/**
 * (#7350 condition 2) A constructor whose prototype object a realm holds member by member: whether a use creates an
 * object of it, and the methods it holds with the prototype in any case (a wrapper's ToPrimitive reads `valueOf` and
 * `toString`; (#7352) an array's ToPrimitive aborts before any read).
 */
interface PinnedPrototype {
  readonly name: string;
  readonly creates: (use: Use) => boolean;
  readonly always: readonly string[];
}
/** Whether a use makes an object of a primitive whose constructor is `name`. */
const createsObjectOf =
  (name: PrimitiveObjectConstructor) =>
  ({ feature, selector }: Use): boolean =>
    feature === "js.object.create-wrapper" && selector === primitiveObjectSelector(name);
const WRAPPER_PROTOTYPES: readonly PinnedPrototype[] = NATIVE_WRAPPER_CONSTRUCTORS.map((name) => ({
  name,
  creates: createsObjectOf(name),
  always: ["valueOf", "toString"],
}));
/** (#7933) The keyed collections' prototypes and (#8570) the weak holders'. */
const COLLECTION_PROTOTYPES: readonly PinnedPrototype[] = COLLECTION_CARRIED.map((name, selector) => ({
  name,
  creates: (use) => use.feature === "js.object.create-collection" && use.selector === selector,
  always: [],
}));
/** (#7699) The contracts that create a RegExp: a literal's, and a constructed one. */
const REGEXP_CREATING: ReadonlySet<string> = new Set(["js.object.create-regexp", "js.object.construct-regexp"]);
/** Uses that create an array or need its prototype (arguments objects hold the intrinsic Array.prototype.values). */
const ARRAY_CONTRACTS: ReadonlySet<string> = new Set([
  "js.object.create-arguments",
  ...ARRAY_CREATIONS,
  "js.object.try-own-values",
  "js.object.try-own-entries",
  ...OWN_KEY_LIST_CONTRACTS,
  "js.object.built-ins",
  "js.object.built-in-keys",
  "js.object.regexp-exec",
  "js.object.string-split",
  "js.object.regexp-split",
  "js.object.json-parse",
]);
/** (#8902) The contracts whose bodies read the kernel's own-key list. */
export const OWN_KEY_WALKS: ReadonlySet<string> = new Set([
  ...OWN_KEY_LIST_CONTRACTS,
  "js.object.for-in-keys",
  "js.object.set-integrity",
  "js.object.test-integrity",
  "js.object.descriptors-define",
]);
const ARRAY_PROTOTYPE: PinnedPrototype = {
  name: "Array",
  creates: (use) => ARRAY_CONTRACTS.has(use.feature),
  always: [],
};
/** (#7574) The realm's root, which every program that holds `Object` can obtain (its `prototype`). */
const OBJECT_PROTOTYPE: PinnedPrototype = {
  name: "Object",
  creates: (use) => intrinsicOf(use) === "%Object%",
  always: [],
};
/** (#8332) The contracts that walk every own key of an object, a non-enumerable method's too. */
const WHOLE_KEY_QUERIES: ReadonlySet<string> = new Set([...WHOLE_KEY_LIST_CONTRACTS, "js.object.set-integrity"]);
/** The keys whose values are the family's own objects, which `pinnedMembers` holds by its own rules, not methods. */
const OBJECT_LINKS: readonly string[] = ["constructor", "prototype"];
/** (#8589) The values only the program's read of their key by name holds (`SPELLED_SYMBOL_KEYED_VALUES`), no pin. */
const SPELLED_VALUES: ReadonlySet<string> = new Set(
  [...SPELLED_SYMBOL_KEYED_VALUES.values()].flatMap((values) => [...values.values()]),
);
/** Whether the key of `use` may name any property. */
const hasUnknownKey = ({ constantKey, isNumberKey }: Use): boolean => constantKey === undefined && !isNumberKey;
/**
 * (#10221) Added to the uses of a page program that builds keys (`AskedKeys`), whose member accesses don't count as
 * computed: the families then hold their methods as for a computed key, and constructors hold all of their functions.
 */
const ANY_KEY: Use = {
  occurrence: -1,
  semanticOccurrence: -1,
  ownerUnitId: "" as Use["ownerUnitId"],
  feature: "js.object.has-own",
};
/** The uses that stand for the keys that the program's own operations don't name: a read reaches what a store or `in` does. */
const usesOf = (asked: AskedKeys = []): readonly Use[] =>
  asked === "any"
    ? [ANY_KEY]
    : asked.map((constantKey): Use => ({ ...ANY_KEY, feature: "js.object.get", constantKey }));
/** Which callable properties (#8150 and accessor functions) a named read, computed descriptor or whole-key query can observe. */
function pinDataMethods(uses: readonly Use[]) {
  const keys = new Set(uses.flatMap((use) => use.constantKey ?? []));
  const computed = uses.filter((use) => COMPUTED_KEY_CONTRACTS.has(use.feature) && hasUnknownKey(use));
  /** (#9574) The map of a define may hold a key the source does not spell, and the root is a target any program reaches. */
  const definesMap = uses.some((use) => use.feature === "js.object.descriptors-define");
  return (id: string, mode: "named" | "computed" | "static", always: readonly string[] = []) => {
    const addresses = (use: Use) =>
      use.receiverIntrinsicSelector === undefined
        ? use.creationOccurrence === undefined
        : NATIVE_INTRINSIC_SELECTORS[use.receiverIntrinsicSelector] === id;
    const all =
      mode === "computed"
        ? computed.length > 0 || (id === OBJECT_PROTOTYPE_ID && definesMap)
        : mode === "static" &&
          (computed.some(addresses) ||
            uses.some((use) => WHOLE_KEY_QUERIES.has(use.feature) && addresses(use)) ||
            (id === MATH_ID && (definesMap || uses.some((use) => use.feature === "js.object.for-in-keys"))));
    const row = modelledRow(NATIVE_REALM_CATALOG.intrinsics.find((entry) => entry.id === id)!);
    return row.properties.flatMap((p) =>
      !OBJECT_LINKS.includes(p.key.value) && (all || keys.has(p.key.value) || always.includes(p.key.value))
        ? propertyFunctions(p).filter((id) => !SPELLED_VALUES.has(id))
        : [],
    );
  };
}
/** The functions a property holds: a method's, or (#8150) an accessor's getter and setter. */
export const propertyFunctions = (p: NativeRealmProperty): readonly string[] =>
  p.kind === "accessor"
    ? [p.get, ...(p.set === undefined ? [] : [p.set])]
    : p.value.kind === "intrinsic"
      ? [p.value.id]
      : [];
/** The reached constructor's static members and prototype methods; implicit conversions also need `always`. */
const pinnedMembers =
  (prototypes: readonly PinnedPrototype[]) =>
  (uses: readonly Use[], named: ReadonlySet<string>): readonly string[] => {
    const methods = pinDataMethods(uses);
    const asksAnyKey = uses.includes(ANY_KEY);
    const queriesPrototype = uses.some(
      (use) => use.feature === "js.object.has-own" && (use.constantKey === "prototype" || hasUnknownKey(use)),
    );
    const isRead = (use: Use) => use.feature === "js.object.get" || use.feature === "js.object.own-descriptor";
    const readsPrototype = uses.some((use) => isRead(use) && (use.constantKey === "prototype" || hasUnknownKey(use)));
    return prototypes.flatMap(({ name, creates, always }) => {
      const [ctor, prototype] = [`%${name}%`, `%${name}.prototype%`];
      if (!uses.some(creates) && !named.has(prototype)) {
        if (!named.has(ctor)) return [];
        // A computed read of an unrelated object does not expose this constructor's prototype.
        // Through an unresolved receiver, a spelled prototype read can still expose it via an alias.
        const addressesPrototype = uses.some((use) =>
          use.receiverIntrinsicSelector !== undefined
            ? NATIVE_INTRINSIC_SELECTORS[use.receiverIntrinsicSelector] === ctor
            : isRead(use) && use.constantKey === "prototype" && use.creationOccurrence === undefined,
        );
        // (#8150) The constructor's own members its keys name stay reachable either way.
        const statics = methods(ctor, "named");
        if (!addressesPrototype && !queriesPrototype) return statics;
        // A held wrapper prototype needs its implicit conversion methods
        // even when a descriptor write, rather than a read, exposes it.
        if (!readsPrototype) return [prototype, ...statics, ...methods(prototype, "named", always)];
      }
      return [
        ctor,
        prototype,
        ...methods(
          ctor,
          asksAnyKey || (name === "Object" && usesSelector(uses, MUTABLE_OBJECT_SELECTOR)) ? "static" : "named",
          always,
        ),
        ...methods(prototype, "computed", always),
      ];
    });
  };
/**
 * (#9545) `pinned` without the legacy statics of %RegExp% where the program cannot reach %RegExp% itself, or (#9445) its
 * source reads %RegExp% and none of them: `input` is a common name, and a realm that holds one records each match.
 */
const withoutUnreachedStatics =
  (pinned: ReturnType<typeof pinnedMembers>): ReturnType<typeof pinnedMembers> =>
  (uses, named) => {
    const ids = pinned(uses, named);
    const reached =
      !usesSelector(uses, REGEXP_WITHOUT_STATICS_SELECTOR) &&
      (named.has(REGEXP_ID) ||
        uses.some(
          (use) => use.constantKey === "constructor" || (hasUnknownKey(use) && COMPUTED_KEY_CONTRACTS.has(use.feature)),
        ));
    return reached ? ids : ids.filter((id) => !REGEXP_LEGACY_STATIC_IDS.includes(id));
  };
/**
 * (#8121) The iterator helpers a key of the program reaches on %IteratorPrototype%, which both iterator families' chains
 * pass: each held instead of missing; (#8358) and %Iterator%'s statics, which a list of its own names reaches too, and
 * (#8361) those the built-in caller compares its callee with.
 */
const iteratorHelpers = (uses: readonly Use[], named: ReadonlySet<string>): readonly string[] => {
  const methods = pinDataMethods(uses);
  return [
    ...methods(ITERATOR_PROTOTYPE_ID, "computed"),
    ...methods(ITERATOR_ID, "static"),
    ...ITERATOR_METHOD_IDS.filter((id) => named.has(id)),
  ];
};
/** The `NATIVE_VALUE_INTRINSICS` ids of the constructors `names` and their members (`%String%`, `%String.x%`). */
const familyIntrinsics = (names: readonly string[]): readonly string[] =>
  NATIVE_VALUE_INTRINSICS.filter((id) => names.some((name) => id === `%${name}%` || id.startsWith(`%${name}.`)));
const BIGINT_STATIC_IDS: readonly string[] = BIGINT_STATICS.map((name) => realmMethodId("BigInt", name));
/**
 * (#7934) `Symbol`, its prototype and the prototype's native methods and `description` getter, which every Symbol's
 * member access reads through, without (#8994) the @@toPrimitive only a Symbol object's conversion calls; (#7732) `BigInt`,
 * its prototype and the prototype's native methods, without the statics.
 */
const PRIMITIVE_FAMILY_BASE = {
  Symbol: [...familyIntrinsics(["Symbol"]).filter((id) => id !== SYMBOL_TO_PRIMITIVE_ID), SYMBOL_DESCRIPTION_GETTER_ID],
  BigInt: familyIntrinsics(["BigInt"]).filter((id) => !BIGINT_STATIC_IDS.includes(id)),
};
/** (#8752) What an object made of a Symbol or a BigInt inherits. */
const primitiveFamilyObjects = (uses: readonly Use[]): readonly string[] =>
  (["Symbol", "BigInt"] as const).flatMap((name) =>
    uses.some(createsObjectOf(name)) ? PRIMITIVE_FAMILY_BASE[name] : [],
  );
/** (#8071) The Promise family with its anonymous built-ins. */
const PROMISE_HELD = [
  ...familyIntrinsics(["Promise"]),
  ...Object.values(PROMISE_ABSTRACT_FUNCTIONS).map(({ id }) => id),
];
/**
 * (#8565, #8898) A stack's family, held whole with its getter: a resource may be another stack, whose disposer the realm
 * reads and calls. `contract` creates its stacks; the other contracts of a stack are its methods', which name it.
 */
function disposableStackFamily({ name, getter, create }: { name: string; getter: string; create: string }): HeldFamily {
  const members = [...familyIntrinsics([name]), getter];
  return { members, contracts: new Set([create]), base: members, throws: ["%TypeError%"] };
}
/**
 * (#8571) Whether a use can yield an object of the buffer constructor `name`: the contract that creates one, and, for
 * an ArrayBuffer, a read of a view's `buffer`, by that key or by one the program computes. So every program that can
 * reach ArrayBuffer.prototype through a buffer holds the members its keys name there, whoever made the buffer.
 */
const yieldsBuffer =
  (name: string, contract: string) =>
  (use: Use): boolean =>
    use.feature === contract ||
    (name === "ArrayBuffer" &&
      (use.constantKey === "buffer" || (use.feature === "js.object.get" && use.constantKey === undefined)));
/**
 * (#7932) A family of buffers: its constructors and prototypes with the prototypes' getters, held whatever the program
 * reads; its methods, statics and (#8571) named getters as pinned. `creation`: each constructor with the contract that
 * creates its objects. `brought`: the family whose buffers its objects are on, held with it. ToIndex and a view past
 * its buffer throw the realm's RangeError.
 */
function bufferFamily(
  creation: Readonly<Partial<Record<BufferAccessorOwner, string>>>,
  contracts: readonly string[],
  brought?: HeldFamily,
): HeldFamily {
  const names = Object.keys(creation) as BufferAccessorOwner[];
  const getters = bufferGetterIds(names);
  const named = bufferGetterIds(names, NAMED_BUFFER_ACCESSORS);
  return {
    members: [...familyIntrinsics(names), ...getters, ...named],
    contracts: new Set(contracts),
    base: [...names.flatMap((name) => [`%${name}%`, `%${name}.prototype%`]), ...getters],
    pinned: pinnedMembers(
      Object.entries(creation).map(([name, contract]) => ({ name, creates: yieldsBuffer(name, contract), always: [] })),
    ),
    throws: ["%RangeError%"],
    brought,
  };
}
const BUFFER_FAMILY = bufferFamily(BUFFER_CREATION, [
  ...BUFFER_CONTRACTS,
  ...BUFFER_BIGINT_CONTRACTS,
  ...BUFFER_TRANSFER_CONTRACTS,
  ...IMMUTABLE_BUFFER_CONTRACTS,
  ...BUFFER_RESIZE_CONTRACTS,
]);
/**
 * (#8038) The generator family: the objects on every generator function's and generator object's chain, and
 * %GeneratorPrototype%'s methods.
 */
const GENERATOR_FAMILY: HeldFamily = {
  members: GENERATOR_IDS,
  contracts: new Set(["js.object.generator-resume", "js.object.generator-done", "js.object.generator-delegated"]),
  base: GENERATOR_IDS,
  implied: ownsGenerator,
  pinned: iteratorHelpers,
};
const ASYNC_GENERATOR_IDS = [
  ASYNC_ITERATOR_PROTOTYPE_ID,
  ASYNC_ITERATOR_PROTOTYPE_ITERATOR_ID,
  ASYNC_GENERATOR_PROTOTYPE_ID,
  ASYNC_GENERATOR_FUNCTION_PROTOTYPE_ID,
  ...ASYNC_GENERATOR_METHOD_IDS,
];
/** (#8333, #8368) What a new async function names, and its start: its [[Prototype]] and Await's closures. */
const ASYNC_FUNCTION_FAMILY: HeldFamily = {
  members: [ASYNC_FUNCTION_PROTOTYPE_ID, ...Object.values(AWAIT_FUNCTIONS).map(({ id }) => id)],
  contracts: new Set(),
  base: [],
};
/** (#8386) The async generator family alike, and the drivers its algorithms name. */
const ASYNC_GENERATOR_FAMILY: HeldFamily = {
  members: [...ASYNC_GENERATOR_IDS, ...Object.values(ASYNC_GENERATOR_FUNCTIONS).map(({ id }) => id)],
  contracts: new Set([
    "js.object.generator-awaited",
    "js.object.create-async-generator",
    "js.object.async-generator-record",
  ]),
  base: ASYNC_GENERATOR_IDS,
};
/**
 * (#7557) The Function family: `Function`, read itself or through `Function.prototype` (the realm's bootstrap
 * function, seeded with its `constructor`). Function.prototype's methods are held by name (`heldPrototypeMethods`).
 */
const FUNCTION_FAMILY: HeldFamily = {
  members: ["%Function%", FUNCTION_PROTOTYPE_ID],
  contracts: new Set(),
  base: ["%Function%"],
  // %GeneratorFunction% needs its parent even when reached only through a prototype.
  implied: ownsGenerator,
};
// (#7978) The TypedArrays: %TypedArray%, the nine constructors and their prototypes come whole, with the buffers
// their views are on; (#8070) %TypedArray.prototype%'s methods, (#8098) %TypedArray%'s statics and (#8332)
// Uint8Array's and its prototype's own functions as the program reads them.
const TYPED_ARRAY_FAMILY: HeldFamily = {
  members: TYPED_ARRAY_ROW_IDS,
  contracts: new Set(TYPED_ARRAY_CONTRACTS),
  base: TYPED_ARRAY_BASE_IDS,
  brought: BUFFER_FAMILY,
  // Uint8Array's own six also where a query of all its keys can reach their owner, whose row lists them.
  pinned: (uses) => {
    const methods = pinDataMethods(uses);
    return [
      ...[TYPED_ARRAY_ID, TYPED_ARRAY_PROTOTYPE_ID].flatMap((id) => methods(id, "computed")),
      ...["%Uint8Array%", "%Uint8Array.prototype%"].flatMap((id) => methods(id, "static")),
    ];
  },
};
const HELD_FAMILIES: readonly HeldFamily[] = [
  // The Error family: the realm's own errors (`Error`, `TypeError`) and `Error.prototype.toString` come with any use,
  // and a bound caught value is one (the one way a realm error becomes a program value).
  {
    members: [
      ...NATIVE_ERROR_CONSTRUCTORS.map((name) => `%${name}%`),
      ERROR_TO_STRING_ID,
      ERROR_IS_ERROR_ID,
      // (#8686, #8927) Held where the program's built-in caller answers them: the source names `stack`, or a key of V8's.
      ERROR_STACK_GETTER_ID,
      ERROR_STACK_SETTER_ID,
      ERROR_CAPTURE_STACK_TRACE_ID,
    ],
    contracts: new Set(["js.object.create-error", "js.object.error-to-string", "js.object.json-parse"]),
    base: ["%Error%", "%TypeError%", ERROR_TO_STRING_ID],
    implied: bindsCaughtValue,
    // (#7350 B3e) A RangeError the legalization raises is the family's where it is held, and pins its constructor
    // (its prototype is `heldWith` it); it never makes the family held.
    // (#7771) JSON.parse builds its SyntaxError with the family's own `js.object.create-error`, so it pins the
    // constructor without being a raised error (`RAISING_FEATURES` reserve a creator outside the family).
    // (#8353) `isError` is a member the program reaches by reading it, or by a key that names it (a descriptor query),
    // (#8927) as are V8's own.
    pinned: (uses) => [
      ...(uses.some((u) => HELD_V8_ERROR_KEYS.has(u.constantKey!)) ? [ERROR_CAPTURE_STACK_TRACE_ID] : []),
      ...(uses.some((u) => u.constantKey === ERROR_IS_ERROR) ? [ERROR_IS_ERROR_ID] : []),
      ...raisedErrors(uses.map(({ feature }) => feature)).map((name) => `%${name}%`),
      ...(uses.some((u) => u.feature === "js.object.json-parse") ? ["%SyntaxError%"] : []),
      ...uses.flatMap(({ feature, selector }) => {
        const name =
          feature === "js.object.create-error" && selector !== undefined
            ? NATIVE_ERROR_CONSTRUCTORS[selector]
            : undefined;
        return name === undefined ? [] : [`%${name}%`];
      }),
    ],
  },
  // The wrapper families and (#7609) the global object: each constructor and the global object the IR reads, alone;
  // (#7561) each prototype and method as pinned.
  {
    members: [...familyIntrinsics(NATIVE_WRAPPER_CONSTRUCTORS), GLOBAL_OBJECT_ID],
    contracts: new Set(["js.object.create-wrapper", "js.object.wrapper-data"]),
    base: [],
    pinned: (uses, named) => [...pinnedMembers(WRAPPER_PROTOTYPES)(uses, named), ...primitiveFamilyObjects(uses)],
  },
  // (#7352) The Array family: `Array` with its static `isArray` ((#8083) `from` and `of` only where the program reads
  // them); the prototype and its methods as pinned. An array's `length` throws the realm's RangeError (ArraySetLength),
  // which a caught value can be.
  {
    members: familyIntrinsics(["Array"]),
    contracts: ARRAY_CONTRACTS,
    base: ["%Array%", IS_ARRAY_ID],
    pinned: (uses, named) => [
      ...pinnedMembers([ARRAY_PROTOTYPE])(uses, named),
      ...(uses.some((u) => u.feature === "js.object.json-parse") ? ["%Array.prototype%"] : []),
      ...(uses.some(({ feature }) => feature === "js.object.create-arguments")
        ? [realmMethodId("Array.prototype", "values")]
        : []),
    ],
    throws: ["%RangeError%"],
  },
  {
    members: familyIntrinsics(["Date"]),
    contracts: new Set(DATE_CONTRACTS),
    base: [DATE_ID, DATE_PROTOTYPE_ID, DATE_NOW_ID, DATE_UTC_ID],
    pinned: pinnedMembers([
      {
        name: "Date",
        creates: (use) => use.feature === "js.object.create-date",
        always: [...DATE_TIME_METHODS, DATE_TO_STRING_METHOD],
      },
    ]),
  },
  // (#7739) The prototype's getters come with it: the prototype's modelled keys are static.
  {
    members: [...familyIntrinsics(["RegExp"]), ...REGEXP_GETTER_IDS, ...REGEXP_LEGACY_STATIC_IDS],
    contracts: new Set([
      ...REGEXP_CREATING,
      "js.object.shared-regexp",
      "js.object.set-regexp-input",
      "js.object.is-regexp",
      "js.object.regexp-adopt-matcher",
      "js.object.regexp-recompiles",
      "js.object.regexp-disown",
      "js.object.regexp-global",
      "js.object.try-regexp-test",
      "js.object.own-regexp-method",
      "js.object.regexp-start",
      ...REGEXP_MATCH_CONTRACTS,
    ]),
    base: [REGEXP_ID, REGEXP_PROTOTYPE_ID, ...REGEXP_GETTER_IDS],
    pinned: withoutUnreachedStatics(
      pinnedMembers([
        {
          name: "RegExp",
          creates: (use) => REGEXP_CREATING.has(use.feature),
          always: ["exec"],
        },
        {
          name: "RegExp",
          creates: (use) => ["js.object.try-regexp-test", "js.object.own-regexp-method"].includes(use.feature),
          always: ["test", "exec"],
        },
      ]),
    ),
  },
  BUFFER_FAMILY,
  // (#8365) The shared buffers, with the buffers, whose carrier and views they use.
  bufferFamily(
    SHARED_BUFFER_CREATION,
    [...SHARED_BUFFER_CONTRACTS, ...SHARED_BUFFER_RESIZE_CONTRACTS, ...SHARED_MEMORY_CONTRACTS],
    BUFFER_FAMILY,
  ),
  // The realm's plain objects (`Math`, (#7709) `console`): each with its methods, alone. (#8402) Math holds
  // every member the realm calls natively, because a key no use names (`Math[k]`, `Reflect.get(Math, k)`) may read any
  // of them.
  ...REALM_OBJECT_ROWS.map(({ name, id }): HeldFamily => {
    const members = familyIntrinsics([name]);
    if (name === "Math")
      return {
        members,
        contracts: new Set(),
        base: [MATH_ID, ...REALM_MATH_ALGORITHMS.map((method) => realmMethodId(name, method))],
        pinned: (uses) =>
          holdsMathProperties((selector) => usesSelector(uses, selector))
            ? pinDataMethods(uses)(MATH_ID, "static")
            : [],
      };
    if (name === "console")
      return {
        members,
        contracts: new Set(),
        // (#9761) The library installs createTask over its slot. Output alone needs only the native methods.
        base: [id, ...CONSOLE_METHODS.map((method) => realmMethodId(name, method))],
        pinned: (uses) => pinDataMethods(uses)(id, "static"),
      };
    return { members, contracts: new Set(), base: members };
  }),
  // (#7732) The BigInt family; `BigInt(s)`'s SyntaxError is the Error family's where that is held.
  {
    members: familyIntrinsics(["BigInt"]),
    contracts: new Set([
      "js.object.bigint-from-string",
      "js.object.bigint-from-number",
      "js.object.bigint-to-string",
      "js.object.bigint-arithmetic",
      "js.object.bigint-compare",
      "js.object.bigint-compare-number",
      "js.object.is-bigint",
      ...BUFFER_BIGINT_CONTRACTS,
    ]),
    base: PRIMITIVE_FAMILY_BASE.BigInt,
    pinned: (uses) => pinDataMethods(uses)(BIGINT_ID, "static"),
    throws: ["%SyntaxError%"],
  },
  TYPED_ARRAY_FAMILY,
  // (#8653) The BigInt arrays: the two constructors and their prototypes come whole, with the TypedArrays and BigInt.
  {
    ...TYPED_ARRAY_FAMILY,
    members: BIGINT_ARRAY_IDS,
    contracts: new Set(BIGINT_ARRAY_CONTRACTS),
    base: [...TYPED_ARRAY_FAMILY.base, ...BIGINT_ARRAY_IDS, ...familyIntrinsics(["BigInt"])],
  },
  // (#7933) The keyed collections, (#8570) and the weak holders in their carrier, as the wrapper families: each
  // constructor the IR reads, alone; its prototype and methods as pinned, with a sized prototype's `size` getter.
  {
    members: [
      ...familyIntrinsics(COLLECTION_CARRIED),
      ...SIZED_COLLECTIONS.map(({ name }) => collectionSizeGetterId(name)),
    ],
    contracts: new Set(["js.object.create-collection"]),
    base: [],
    pinned: (uses, named) => {
      const held = pinnedMembers(COLLECTION_PROTOTYPES)(uses, named);
      const sized = SIZED_COLLECTIONS.filter(({ name }) => held.includes(`%${name}.prototype%`));
      return [...held, ...sized.map(({ name }) => collectionSizeGetterId(name))];
    },
  },
  // (#7934) The Symbol family.
  {
    members: PRIMITIVE_FAMILY_BASE.Symbol,
    contracts: new Set([
      "js.object.symbol-create",
      "js.object.symbol-for",
      "js.object.symbol-key-for",
      "js.object.symbol-description",
      "js.object.is-symbol",
    ]),
    base: PRIMITIVE_FAMILY_BASE.Symbol,
  },
  GENERATOR_FAMILY,
  // (#8114) The array iterators: %ArrayIteratorPrototype% with `next`, on %IteratorPrototype%, which every array
  // iterator inherits; (#8126) the Map and the Set iterators alike, each family held by the contract creating one.
  ...ITERATOR_OBJECT_KINDS.map((kind) => ({
    members: iteratorObjectIds(kind),
    contracts: new Set([ITERATOR_OBJECTS[kind].create]),
    base: [...ITERATOR_BASE, ...iteratorObjectIds(kind)],
    pinned: iteratorHelpers,
  })),
  // (#8961) `Iterator` read by its name.
  { members: ITERATOR_BASE, contracts: new Set(), base: ITERATOR_BASE, pinned: iteratorHelpers },
  // (#8361) The iterator helper objects and (#8371) Iterator.from's wrappers.
  ...LAZY_ITERATOR_KINDS.map((kind) => ({
    members: lazyIteratorIds(kind),
    contracts: new Set([LAZY_ITERATOR_OBJECTS[kind].create]),
    base: [...ITERATOR_BASE, ...lazyIteratorIds(kind)],
    pinned: iteratorHelpers,
  })),
  // The iterator and native getter identity tests read these functions directly, even when the
  // corresponding owner is absent. A symbol property on a held owner also retains its value below.
  {
    members: [
      ITERATOR_PROTOTYPE_ITERATOR_ID,
      STRING_ITERATOR_ID,
      ...SPELLED_VALUES,
      SYMBOL_TO_PRIMITIVE_ID,
      ...SPECIES_CONSTRUCTORS.map(speciesGetterId),
    ],
    contracts: new Set<string>(),
    base: [],
  },
  // (#8039) Proxy: the constructor, `revocable` and (#8254) the revokers' algorithm, with the carrier its proxies are and the TypeErrors of its traps.
  {
    members: familyIntrinsics(["Proxy"]),
    contracts: new Set([
      "js.object.proxy-create",
      "js.object.is-proxy",
      "js.object.proxy-target",
      "js.object.proxy-handler",
      "js.object.create-linked",
      "js.object.proxy-link",
      "js.object.closes-cycle",
      "js.object.link-proxy",
      "js.object.proxy-callable",
      "js.object.proxy-revoke",
    ]),
    base: familyIntrinsics(["Proxy"]),
    throws: ["%TypeError%"],
  },
  // (#8040) The Promise family: `Promise`, its prototype and their members, held whole where the IR reads one;
  // (#8071) with the resolving functions' built-ins and the promise and job contracts.
  {
    members: PROMISE_HELD,
    contracts: new Set([
      "js.object.create-promise",
      "js.object.promise-state",
      "js.object.promise-result",
      "js.object.promise-settle",
      "js.object.promise-react",
      "js.object.promise-claim",
      "js.object.promise-record-set",
      "js.object.enqueue-job",
      "js.object.take-jobs",
      "js.object.agent-waiters",
      "js.object.rejection-watcher",
      "js.object.async-context",
    ]),
    base: PROMISE_HELD,
    throws: ["%TypeError%"],
  },
  disposableStackFamily(DISPOSABLE_STACKS.disposableStack),
  disposableStackFamily(DISPOSABLE_STACKS.asyncDisposableStack),
  // (#7574) The Object family: `Object` and the realm's root; the root's methods and (#7580) `Object`'s statics as
  // pinned.
  {
    members: [
      "%Object%",
      OBJECT_PROTOTYPE_ID,
      ...NATIVE_OBJECT_PROTOTYPE_CONVERSIONS.map(objectPrototypeMethodId),
      ...OBJECT_STATIC_NAMES.map((name) => realmMethodId("Object", name)),
    ],
    contracts: new Set(["js.object.json-parse"]),
    base: ["%Object%", OBJECT_PROTOTYPE_ID],
    pinned: pinnedMembers([OBJECT_PROTOTYPE]),
  },
  FUNCTION_FAMILY,
  ASYNC_FUNCTION_FAMILY,
  // (#8586) The element functions, which only a keyed combinator names.
  { members: Object.values(KEYED_ELEMENT_FUNCTIONS).map(({ id }) => id), contracts: new Set(), base: [] },
  ASYNC_GENERATOR_FAMILY,
  // (#8612) Annex B's global functions of a string, (#8928) parseInt and parseFloat, (#9162) isNaN and isFinite, (#9723)
  // eval, each alone; their contracts throw nothing.
  {
    members: [
      "eval",
      ...ANNEX_B_STRING_FUNCTION_NAMES,
      ...NUMBER_STRING_FUNCTION_NAMES,
      ...GLOBAL_NUMBER_PREDICATES,
    ].map(intrinsicId),
    contracts: new Set(),
    base: [],
  },
  // (#8572) The URI functions, each alone; a malformed string throws the realm's URIError.
  {
    members: URI_FUNCTION_NAMES.map(intrinsicId),
    contracts: URI_FUNCTION_CONTRACTS,
    base: [],
    throws: ["%URIError%"],
  },
];
/**
 * (#7354 G1, #7350 B3a) The family members the realm holds, derived only from what the program's IR emitted: for each
 * family the program uses (an intrinsic read of a member, a use of one of its contracts, or what the family implies),
 * its base and every other member the IR reads. The legalization decides what to emit (`holdsFamily`); this never
 * re-derives that decision from the source, so the two cannot disagree. Where a family is not held no code reads it.
 */
function heldFamilies(uses: readonly Use[], program: PreparedIrProgram): ReadonlySet<string> {
  const named = new Set(uses.map(intrinsicOf).filter((id): id is string => id !== undefined));
  if (usesSelector(uses, GLOBAL_NAMES_SELECTOR)) for (const { id } of GLOBALS_HELD_UNSTORED) named.add(id);
  for (const name of globalNamesOf(program.startup)?.stored ?? []) named.add(HELD_GLOBALS.get(name)!.id);
  // A presence test of a conversion method needs the root's own property, also where nothing reads its value. Its proof
  // of absence tells it from the `js.object.has` ToPrimitive makes itself.
  for (const { feature, constantKey } of uses) {
    const method = feature === "js.object.unheld" ? objectPrototypeConversion(constantKey ?? "") : undefined;
    if (method !== undefined) named.add(OBJECT_PROTOTYPE_ID).add(objectPrototypeMethodId(method));
    // (#9372, #9422) A `__proto__` access looks for the root's accessor on the chain.
    if (feature === "js.object.has-own" && OBJECT_PROTOTYPE_ACCESSOR_KEYS.has(constantKey ?? ""))
      named.add(OBJECT_PROTOTYPE_ID);
  }
  const features = new Set<string>(uses.map(({ feature }) => feature));
  const used = HELD_FAMILIES.filter(
    (family) =>
      family.members.some((id) => named.has(id)) ||
      [...family.contracts].some((contract) => features.has(contract)) ||
      family.implied?.(program) === true,
  );
  const thrown = used.flatMap((family) => family.throws ?? []);
  const linked = {
    function: FUNCTION_FAMILY,
    generator: GENERATOR_FAMILY,
    asyncGenerator: ASYNC_GENERATOR_FAMILY,
    asyncFunction: ASYNC_FUNCTION_FAMILY,
  };
  return new Set([
    ...used.flatMap(({ brought }) => (brought ? [...brought.base, ...(brought.pinned?.(uses, named) ?? [])] : [])),
    ...used.flatMap((family) => [
      ...family.base,
      ...family.members.filter((id) => named.has(id) || thrown.includes(id)),
      ...(family.pinned?.(uses, named) ?? []),
    ]),
    ...heldFunctionConstructors((family) => used.includes(linked[family])),
  ]);
}
/**
 * The functions a well-known symbol key reaches on a held owner, by the symbol: (#8108) each constructor's
 * `get [Symbol.species]`, (#8119) each default iterator (`DEFAULT_ITERATORS`). (#8589) A value only the
 * program's read of its key reaches (`SPELLED_SYMBOL_KEYED_VALUES`) is held where that read names it.
 */
const SYMBOL_KEYED_VALUES: readonly (readonly [symbol: number, owner: string, value: string])[] = [
  ...REGEXP_SYMBOL_METHODS.map(({ symbol, id }) => [symbol, REGEXP_PROTOTYPE_ID, id] as const),
  ...SPECIES_CONSTRUCTORS.map((name) => [WELL_KNOWN_SYMBOL_IDS.species, `%${name}%`, speciesGetterId(name)] as const),
  ...[...DEFAULT_ITERATORS].map(([owner, value]) => [WELL_KNOWN_SYMBOL_IDS.iterator, owner, value] as const),
];
/**
 * The {@link SYMBOL_KEYED_VALUES} of each held owner, where the program reads the symbol: the realm then holds the
 * owner's property under it, which a read by the key (the only key to a species getter) finds.
 */
function heldSymbolKeyedValues(uses: readonly Use[], held: ReadonlySet<string>): string[] {
  const read = new Set(
    uses.flatMap(({ feature, selector }) => (feature === "js.object.well-known-symbol" ? [selector] : [])),
  );
  // A computed read or a property descriptor on %Symbol% exposes the same key without a selector call.
  const fromConstructor = held.has(SYMBOL_ID);
  return SYMBOL_KEYED_VALUES.flatMap(([symbol, owner, value]) =>
    (fromConstructor || read.has(symbol)) && held.has(owner) ? [value] : [],
  );
}
/** The queries of every own key of an object, (#9741) `Object.isFrozen` too. */
const ALL_KEY_QUERIES: ReadonlySet<string> = new Set([
  "js.object.own-keys",
  "js.object.own-names",
  "js.object.test-integrity",
]);
/**
 * (#8547) The rows of `held` that a query of all own keys can reach, each of which the realm then holds complete
 * (`completeRow`): of a built-in the source names, that row; of any other value (`Reflect.ownKeys(x)`), every held row
 * and those its properties lead to. Adds the values of their properties to `held`. `Object.getOwnPropertyNames(x)` of
 * an unnamed value reaches none: the kernel aborts it on a built-in, as test262's own helpers call it everywhere.
 * (#8752) %Symbol.prototype% is complete where the program makes Symbol objects: their conversion finds its @@toPrimitive.
 */
function reachCompleteRows(uses: readonly Use[], held: Set<string>): readonly string[] {
  const queries = uses.filter(({ feature }) => ALL_KEY_QUERIES.has(feature));
  const named = new Set(
    queries.flatMap(({ receiverIntrinsicSelector: selector }) =>
      selector === undefined ? [] : [NATIVE_INTRINSIC_SELECTORS[selector]!],
    ),
  );
  const reachesAny = queries.some(
    (use) =>
      use.feature === "js.object.own-keys" &&
      use.receiverIntrinsicSelector === undefined &&
      use.creationOccurrence === undefined,
  );
  const makesSymbolObjects = uses.some(createsObjectOf("Symbol"));
  const complete: string[] = [];
  // A Set's iteration visits the values added during it.
  for (const id of held) {
    const converts = makesSymbolObjects && id === SYMBOL_PROTOTYPE_ID;
    const row = reachesAny || converts || named.has(id) ? completeRow(id) : undefined;
    if (row === undefined) continue;
    complete.push(id);
    for (const value of row.properties.flatMap(propertyFunctions)) held.add(value);
    // A constructor's [[Prototype]] is a function the realm links to (%Function% of %GeneratorFunction%).
    if (row.callable && row.prototype && id !== FUNCTION_PROTOTYPE_ID) held.add(row.prototype);
  }
  return complete;
}
/** A property whose value is an intrinsic outside `ids` is no property the realm seeds (`Array.prototype.map`). */
const holdsValue =
  (ids: ReadonlySet<string>) =>
  (property: NativeRealmProperty): boolean =>
    refersWithin(ids, property);
/**
 * (#7354 G1) The catalog rows of the realm `description` holds: those of every realm and those its held values bring,
 * (#7350 B3b-0) each as far as a realm models it (`modelledRow`); (#7561) a family row without the properties whose
 * value the realm does not hold, which no key of the program reaches (`pinnedMembers`). (#7580) A callable row of
 * every realm is a function value only where the realm holds it (`intrinsics`, as P1's methods and `Object`'s statics).
 */
export function heldCatalogRows(description: NativeRealmDescription): readonly NativeRealmIntrinsic[] {
  const values = heldValueIds(description);
  const mathOwnProperties = holdsMathProperties((selector) => description.intrinsicSelectors.includes(selector));
  const mutableObject = description.intrinsicSelectors.includes(MUTABLE_OBJECT_SELECTOR);
  return heldRows(description).map((row) => {
    const properties = row.properties.filter(holdsValue(values));
    if (row.id === GLOBAL_OBJECT_ID && description.globalKeys)
      return {
        ...row,
        properties: [...properties, ...builtinProperties(description.globalKeys).filter(holdsValue(values))],
      };
    if (row.id === "%Object%" && mutableObject) {
      const { fixed: _fixed, identityOnly, ...ordinary } = row;
      return { ...ordinary, ...(properties.length === row.properties.length ? {} : { identityOnly }), properties };
    }
    if (description.completeRows?.includes(row.id)) return row;
    if (row.id === MATH_ID && (!mathOwnProperties || properties.length !== row.properties.length)) {
      const { initialStringKeys, ...identity } = row;
      return {
        ...identity,
        identityOnly: initialStringKeys!,
        ...(mathOwnProperties ? { initialStringKeys } : {}),
        properties: mathOwnProperties
          ? properties
          : properties.filter((p) => p.kind === "data" && p.value.kind === "intrinsic"),
      };
    }
    return row.heldWith === undefined || properties.length === row.properties.length ? row : { ...row, properties };
  });
}
/** The built-ins the global object stores beside those of its row (`GlobalObjectKeys.builtins`). */
const builtinProperties = ({ builtins }: GlobalObjectKeys) =>
  builtins === "all"
    ? GLOBAL_NAME_PROPERTIES
    : GLOBAL_NAME_PROPERTIES.filter(({ key }) => builtins.includes(key.value));
/** (#8679) The built-ins a program's global object stores by name; one plan of its startup holds them. */
const globalNamesOf = (startup: readonly IrModuleInitPlan[]): IrModuleInitPlan["globalNames"] =>
  startup.find(({ globalNames }) => globalNames)?.globalNames;
/** Whether the program may read any own property of %Math%: it names one, or (#8551) reaches it by a computed name. */
const holdsMathProperties = (holds: (selector: number) => boolean): boolean =>
  holds(MATH_OWN_PROPERTIES_SELECTOR) || holds(GLOBAL_NAMES_SELECTOR);
const usesSelector = (uses: readonly Use[], selector: number): boolean =>
  uses.some((use) => selectorOf(use) === selector);
/** (#8213) `row` without the properties of the global functions the program's global object leaves out. */
const withoutUnseeded = (row: NativeRealmIntrinsic, unseeded: readonly string[]): NativeRealmIntrinsic => ({
  ...row,
  properties: row.properties.filter(({ key }) => key.kind !== "string" || !unseeded.includes(key.value)),
});
/** The catalog rows the realm `description` holds, each as far as a realm models it, or (#8547) complete. */
const heldRows = (description: NativeRealmDescription): readonly NativeRealmIntrinsic[] =>
  description.catalog.intrinsics.flatMap((row) => {
    if (row.heldWith !== undefined && !description.intrinsics.includes(row.heldWith)) return [];
    if (description.completeRows?.includes(row.id)) return [completeRow(row.id)!];
    if (row.id === GLOBAL_OBJECT_ID && description.globalKeys)
      return [withoutUnseeded(row, description.globalKeys.unseeded)];
    return [withErrorExtensions(modelledRow(row), (id) => description.intrinsics.includes(id))];
  });
/**
 * (#7692) The ids of the catalog rows whose value the realm `description` holds: a held row's, but a callable's of every
 * realm only where the realm holds it (`intrinsics`, the bootstrap pair). The one answer to whether the realm holds a
 * built-in value: `heldCatalogRows` keeps, and the kernel seeds (`realmEntryOf`), a reference to exactly these.
 */
export function heldValueIds(description: NativeRealmDescription): ReadonlySet<string> {
  const values = new Set([...description.catalog.bootstrap, ...description.intrinsics]);
  return new Set(
    heldRows(description).flatMap(({ id, heldWith, callable }) =>
      callable !== undefined && heldWith === undefined && !values.has(id) ? [] : [id],
    ),
  );
}
/** Whether `property` refers to no catalog row outside `ids`: neither its value nor an accessor's function. */
export const refersWithin = (ids: ReadonlySet<string>, property: NativeRealmProperty): boolean =>
  propertyFunctions(property).every((id) => ids.has(id));
/**
 * (#7692) The keys the realm left out (`UnheldKeys`, by catalog id), where its program asks for them: a computed key a
 * receiver's chain lacks may name one, which would answer the access in the realm's stead (`js.object.unheld`). A
 * data property is left out where its value is a row the realm does not hold, or (Math held as an identity) is no
 * function, an accessor unless the kernel seeds it (`familyProperties`: (#7489) where the program can reach one and the
 * realm holds both its functions), and (#7354 G1) of the Error constructor those of `V8_ERROR_KEYS`, writable data
 * properties, that its row lacks: (#8804, #8927) the complete row and that of a program which names a key have the two
 * V8 holds, and (#9105) the hook is no missing key where the program spells it.
 * An identity-only row is omitted: an own miss in one aborts in the kernel. A key stops an inherited write where OrdinarySet would not create the receiver's own property
 * (§10.1.9.2): an accessor's or a read-only data property's. (#8827) A read of a bound function may inherit every key of
 * `V8_ERROR_KEYS`, a held one too: the realm gives it Function.prototype, not its target's [[Prototype]] (#8133).
 */
export function unheldKeysOf(description: NativeRealmDescription): UnheldKeys | undefined {
  if (!description.features.includes("js.object.unheld")) return undefined;
  const values = heldValueIds(description);
  const blocksWrite = (property: NativeRealmProperty): boolean => property.kind === "accessor" || !property.writable;
  const objects = heldRows(description).flatMap((row) => {
    const { id, identityOnly, properties } = row;
    if (identityOnly || id === MATH_ID || !values.has(id)) return [];
    const accessors = seedsAccessors(row, description);
    const seeded = (property: NativeRealmProperty): boolean =>
      refersWithin(values, property) && (property.kind === "data" || accessors);
    const unheld = properties.filter((property) => property.key.kind === "string" && !seeded(property));
    const blocking = unheld.filter(blocksWrite);
    const keys = [
      ...[...blocking, ...unheld.filter((property) => !blocksWrite(property))].map(({ key }) => key.value),
      ...(id === ERROR_ID
        ? [...(description.preparesStackTrace ? HELD_V8_ERROR_KEYS : V8_ERROR_KEYS)].filter(
            (name) => !properties.some(({ key }) => key.value === name),
          )
        : []),
    ];
    if (keys.length === 0) return [];
    return [{ object: id, keys, blocking: blocking.length }];
  });
  if (!values.has(ERROR_ID)) return { error: [], boundFunction: [], objects };
  return {
    // (#8686) V8 gives every error an own `stack`: a key the realm answers only where it holds Error.prototype's.
    error: values.has(ERROR_STACK_GETTER_ID) ? [] : [ERROR_STACK],
    boundFunction: [...V8_ERROR_KEYS],
    objects,
  };
}
/**
 * Whether the kernel seeds the accessors of `row` whose functions the realm holds (`familyProperties`): (#7739) a family
 * object's and the root's, (#8108) a family constructor's, and (#7489) %Function.prototype%'s only where the program can
 * reach one.
 */
export const seedsAccessors = (
  { callable, heldWith }: Pick<NativeRealmIntrinsic, "callable" | "heldWith">,
  description: NativeRealmDescription,
): boolean => callable === undefined || heldWith !== undefined || description.restrictedFunctionAccessors;
/**
 * The literal texts of the held rows, once each: each callable's initial name, a partially materialized object's
 * complete initial string keys (#7816, which its own-miss guard compares) and (#9158) likewise a partly held
 * constructor's, each property's string key and string value, skipping a property whose value the realm does not hold
 * (#7354 A1). A superset of what the kernel seeds (`familyProperties`): any held row's id counts as held, since
 * reserving a text the kernel never reads is harmless while a missing one fails the fill. The realm's literal plan and
 * the public builtin declaration read this one set.
 */
export function heldCatalogRowTexts(rows: readonly NativeRealmIntrinsic[]): readonly string[] {
  const held = holdsValue(new Set(rows.map((row) => row.id)));
  return [
    ...new Set(
      rows.flatMap((row) => [
        ...(row.callable ? [row.callable.initialName] : []),
        ...(row.initialStringKeys ?? []),
        ...((row.identityOnly && row.callable && unstoredOwnKeys(row.id)) || []),
        ...row.properties
          .filter(held)
          .flatMap((property) => [
            ...(property.key.kind === "string" ? [property.key.value] : []),
            ...(property.kind === "data" && property.value.kind === "string" ? [property.value.value] : []),
          ]),
      ]),
    ),
  ];
}
/** The operations that walk the keys of any object: (#8045) a for-in and (#9011) the lists of string keys. */
const WALKS_GLOBAL_KEYS: ReadonlySet<string> = new Set(["js.object.for-in-keys", ...STRING_KEY_LISTS]);
/**
 * (#8718) The global object's own keys, where the realm holds the object, which it does for a stored one and for a key
 * the storage may lack. Then a key neither the declarations nor the realm's globals name is an own miss, and (#8414)
 * one they name is an own property; elsewhere only the stored keys matter. (#8653) The BigInt arrays' names are the
 * realm's where it holds them: a program that names neither carries no text of theirs.
 */
function globalObjectKeys(
  startup: readonly IrModuleInitPlan[],
  uses: NativeObjectAccessRequirements["uses"],
  held: Set<string>,
  whole: boolean,
): GlobalObjectKeys | undefined {
  // (#7363) A global direct eval's `var` name, (#8004) or a name nothing binds, read through the global binding object
  // by its constant key.
  const bindingKeys = uses.flatMap(({ feature, constantKey }) =>
    feature === "js.object.global-binding-object" && constantKey !== undefined ? [constantKey] : [],
  );
  const {
    stored: names = [],
    live: writtenNames = [],
    unseeded: declaredFunctions = [],
    pinned = [],
  } = globalNamesOf(startup) ?? {};
  // (#8213) The realm seeds its global functions as configurable properties, and a value read of one asks the object.
  const asked = [...writtenNames, ...GLOBAL_FUNCTION_IDS.keys()];
  if (bindingKeys.some((key) => realmGlobalMayHold(key) && !isObjectPrototypeName(key) && !asked.includes(key)))
    fail("a global-object property read names a global the realm holds");
  // (#8635) The storage of a whole runtime holds each global function, so a write of one that is not live aborts.
  const [kept, unseeded] = whole ? [[...pinned, ...declaredFunctions], []] : [pinned, declaredFunctions];
  const live = asked.filter((name) => !kept.includes(name));
  const declared = startup.flatMap((plan) => plan.globalKeys ?? []);
  const stored = declared.filter(({ state }) => state === "stored");
  const readsNames = whole || usesSelector(uses, GLOBAL_NAMES_SELECTOR);
  const readsUnstored =
    readsNames ||
    bindingKeys.some((key) => !GLOBAL_FUNCTION_IDS.has(key)) ||
    // (#9218) Another realm's global object is read like any object, by keys no plan of the Script knows.
    uses.some(({ feature }) => feature === "js.object.create-realm") ||
    startup.some((plan) => plan.readsUnstoredGlobalKey);
  // (#8781) Another realm's entry answers its copy of the global object.
  const makesRealms = uses.some(({ feature }) => feature === "js.object.create-realm");
  if (stored.length || readsUnstored || bindingKeys.length || makesRealms) held.add(GLOBAL_OBJECT_ID);
  if (!held.has(GLOBAL_OBJECT_ID)) return undefined;
  // An access of one global function's key seeds all of them, so that each is there for a key known at run time only.
  // (#10175) So does code that reads the value of every key, for which every other built-in is stored.
  const readsFunction = uses.some(
    ({ constantKey }) => constantKey !== undefined && GLOBAL_FUNCTION_IDS.has(constantKey),
  );
  if (readsFunction || names.length === HELD_GLOBALS.size) for (const id of GLOBAL_FUNCTION_IDS.values()) held.add(id);
  if (!readsUnstored && !uses.some(({ feature }) => WALKS_GLOBAL_KEYS.has(feature)))
    return { declared: stored, builtins: names, live, unseeded };
  const unnamed: readonly string[] = held.has(BIGINT_ARRAY_PROTOTYPE_ID) ? [] : BIGINT_ARRAY_CONSTRUCTORS;
  return {
    declared,
    realm: STANDALONE_GLOBAL_NAMES.filter((name) => !unnamed.includes(name)),
    builtins: readsNames ? "all" : names,
    live,
    unseeded,
  };
}
/**
 * (#9105) Whether the program names V8's hook where the source survey sees it, which then has the reads of `stack` call it
 * (`dynamic-error-stack.ts`). A write under a name the compiler put together (`"prepare" + "StackTrace"`) asks for an
 * unheld key, unlike one of a spelled name.
 */
const spellsPrepareStackTrace = (uses: readonly Use[]): boolean => {
  const named = uses.filter(({ constantKey }) => constantKey === ERROR_PREPARE_STACK_TRACE);
  return (
    named.length > 0 &&
    !named.some(({ feature, selector }) => feature === "js.object.unheld" && selector === UNHELD_ACCESS.write)
  );
};
/** (#10122) No program that shares its buffers' bytes is on a compiled library, so that holds none of those functions. */
const WHOLE_RUNTIME_FEATURES = ORDINARY_OBJECT_RUNTIME_FEATURES.filter(
  (feature) => !(SHARED_MEMORY_CONTRACTS as readonly string[]).includes(feature),
);
function calculate(
  program: PreparedIrProgram,
  projection: PreparedIrProgramRuntimeProjection,
  source: NativeSourceClosureRequirements | undefined,
  access: NativeObjectAccessRequirements,
): NativeRealmDescription | undefined {
  assertNativeObjectAccessRequirementsCurrent(access);
  if (access.demands.program !== program || access.demands.projection !== projection)
    fail("foreign access program/projection");
  if (source) {
    if (source.demands.program !== program || source.demands.projection !== projection)
      fail("foreign source program/projection");
  }
  const selectedSource =
    !!source &&
    !!(source.signatures.length || source.shapes.length || source.units.length || source.allocations.length);
  const numbers = convertsNumbers(access);
  const families = heldFamilies([...access.uses, ...usesOf(program.askedKeys)], program);
  const whole = program.wholeRuntime === true;
  const held = new Set(
    whole
      ? [...NATIVE_VALUE_INTRINSICS, ...COMPLETE_ROW_VALUES]
      : [...families, ...heldPrototypeMethods(access.uses), ...heldSymbolKeyedValues(access.uses, families)],
  );
  const completeRows = whole
    ? [...held].filter((id) => completeRow(id) !== undefined)
    : reachCompleteRows(access.uses, held);
  const globalKeys = globalObjectKeys(program.startup, access.uses, held, whole);
  if (!whole && !selectedSource && !access.uses.length && !numbers && !globalKeys && !ownsGenerator(program))
    return undefined;
  return {
    key: "native-realm",
    catalog: NATIVE_REALM_CATALOG,
    sourceUnits: source?.units.map((row) => row.unitId) ?? [],
    features: whole ? WHOLE_RUNTIME_FEATURES : [...new Set(access.uses.map(({ feature }) => feature))],
    intrinsicSelectors: whole
      ? [...NATIVE_INTRINSIC_SELECTORS.keys()]
      : [...new Set(access.uses.flatMap((use) => selectorOf(use) ?? []))],
    intrinsics: [...NATIVE_VALUE_INTRINSICS, ...COMPLETE_ROW_VALUES].filter(
      (id) => held.has(id) && !NATIVE_REALM_CATALOG.bootstrap.includes(id),
    ),
    ...(completeRows.length ? { completeRows } : {}),
    restrictedFunctionAccessors:
      whole || access.uses.some(readsRestrictedFunctionKey) || completeRows.includes(FUNCTION_PROTOTYPE_ID),
    // A library and the programs on it share one body, whichever of them names the hook.
    ...(whole || spellsPrepareStackTrace(access.uses) ? { preparesStackTrace: true as const } : {}),
    ...(globalKeys ? { globalKeys } : {}),
    unavailable: [
      ...NATIVE_REALM_CATALOG.intrinsics.flatMap((row) =>
        row.callable?.implementation === "unavailable" ? [{ id: row.id, role: row.callable.algorithm }] : [],
      ),
      ...NATIVE_REALM_CATALOG.remaining.map((role) => ({ id: "realm", role })),
    ],
    completionScope: "native-realm-bootstrap",
  };
}
/** Issue only from the exact prepared projection and real callable/property/conversion occurrences. */
export function deriveNativeRealmRequirements(
  program: PreparedIrProgram,
  projection: PreparedIrProgramRuntimeProjection,
  sourceRequirements?: NativeSourceClosureRequirements,
): NativeRealmRequirements | undefined {
  const access = deriveNativeObjectAccessRequirements(program, projection);
  const source =
    sourceRequirements === undefined ? planNativeSourceClosureRequirements(program, projection) : sourceRequirements;
  const data = calculate(program, projection, source, access);
  if (!data) return undefined;
  const description = freezePreparedIrValue(data) as NativeRealmDescription;
  const pack = Object.freeze({ program, projection, ...(source ? { source } : {}), access, description });
  return realmPacks.issue(pack);
}
/** A use checks only that the planner issued the pack (`issued-packs.ts`; #7354 Perf4). */
export const assertNativeRealmRequirementsIssued = realmPacks.assertIssued;
