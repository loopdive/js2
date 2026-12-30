// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { buildIndexedBooleanTest } from "../../../runtime/wasmgc/values/regexp-indexed-alternatives.js";
import { REGEXP_ORIGINAL_SOURCE_FIELD } from "../../../runtime/wasmgc/values/regexp-carrier-layouts.js";
import { mayNeedLinearSearch } from "../../../runtime/contracts/regexp-step-bound.js";
import { REALM_BRAND, REGEXP_PROTOTYPE_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import {
  asOrdinaryObject,
  maskOwnDataEntryFlags,
  storeOwnDataValue,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import {
  NATIVE_OBJECT_INITIAL_CAPACITY,
  filledStorageFields,
} from "../../../runtime/wasmgc/values/ordinary-object-storage-bodies.js";
import { DESCRIPTOR_WORD } from "../../../shared/contracts/descriptor-word.js";
import {
  builtinTypeError,
  builtinUndefined,
  readBuiltinRealmGlobal,
  type BuiltinFunctionBodyOperands,
} from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { BuiltinFunctionPropertyOperands } from "../../../runtime/wasmgc/values/builtin-function-property-bodies.js";
import {
  emitRegExpBuiltinExec,
  indexedBooleanCaptureArray,
  type RegExpBuiltinExecOperands,
  type RegExpBuiltinMatch,
} from "../../../runtime/wasmgc/values/regexp-test-body.js";
import { buildStringSplitDefinition } from "../../../runtime/wasmgc/values/realm-string-split.js";
import { flattenStringParam } from "../../../runtime/wasmgc/values/string-flatten-bodies.js";
import { regExpExecResult } from "../../../runtime/wasmgc/values/realm-regexp-result.js";
import {
  regExpGlobalBody,
  type RegExpReplaceOperands,
  regExpReplaceResult,
} from "../../../runtime/wasmgc/values/realm-regexp-replace.js";
import { newArray } from "../../../runtime/wasmgc/values/dense-array-bodies.js";
import { knownDataEntry } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { knownPropertyTable } from "../../../runtime/wasmgc/values/known-property-table.js";
import { heldPrototype } from "./native-builtin-functions.js";
import { denseArrayOperations } from "./native-dense-arrays.js";
import type { NativeRealmArrays } from "./native-realm-arrays.js";
import type { NativeRealmRegExpLegacy } from "./native-realm-regexp-legacy.js";
import { reserveNativeStaticRegExpVm } from "./native-regexp-vm.js";
import type { NativeRegExpPatternCompiler } from "./native-regexp-pattern-compiler.js";
import type { reserveNativeRegExpLiteralResources } from "./native-regexp-literals.js";
import type { NativeStringFlattenReservations } from "./native-string-flatten.js";
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, NO_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import {
  executeNativeResourceRecipe,
  freezeNativeResourceRecipe,
  requireNativeDeclaredReservation,
} from "./native-resource-declarations.js";
import type {
  NativeResourceRecipe,
  NativeStringValueDeclaration,
} from "../../../runtime/wasmgc/values/native-resource-declaration-types.js";
import { firstSlot, reserveSlotCarrier } from "./native-slot-carriers.js";

/** (#8640) `create` takes the number of a literal in the table of `createMatcher`, so each table has its own `create`. */
const createKey = (key: string, createMatcher: string) => `${key}:create:${createMatcher}`;

export function declareNativeRealmRegExpResources(
  key: string,
  keys: { readonly matcher: string; readonly createMatcher: string },
  constructs: boolean,
): NativeResourceRecipe {
  const declarations: NativeStringValueDeclaration[] = [
    {
      key: key + ":wrap",
      role: ["realm-regexp", "wrap"],
      space: "function",
      name: "__realm_regexp_wrap",
      signature: { params: [{ kind: "ref", typeKey: keys.matcher }], results: [{ kind: "externref" }] },
    },
    {
      key: createKey(key, keys.createMatcher),
      role: ["realm-regexp", "create"],
      owner: "program",
      space: "function",
      name: "__realm_regexp_create",
      signature: { params: [{ kind: "i32" }], results: [{ kind: "externref" }] },
    },
    {
      key: key + ":is-regexp",
      role: ["realm-regexp", "is-regexp"],
      space: "function",
      name: "__realm_is_regexp",
      signature: { params: [{ kind: "externref" }], results: [{ kind: "i32" }] },
    },
    ...(constructs
      ? ([
          {
            key: key + ":construct",
            role: ["realm-regexp", "construct"],
            space: "function",
            name: "__realm_regexp_construct",
            signature: { params: [{ kind: "externref" }, { kind: "externref" }], results: [{ kind: "externref" }] },
          },
        ] satisfies NativeStringValueDeclaration[])
      : []),
  ];
  return freezeNativeResourceRecipe({
    declarations,
    reservationSteps: declarations.map(({ key: resourceKey }) => ({
      phase: "resources",
      kind: "reserve",
      resourceKey,
    })),
  });
}

export function reserveNativeRealmRegExpResources(
  tx: PhysicalModuleReservations,
  key: string,
  inputs: {
    readonly object: TypeReservation;
    readonly propMap: TypeReservation;
    readonly propEntry: TypeReservation;
    readonly literals: ReturnType<typeof reserveNativeRegExpLiteralResources>;
    /** (#7699) Where the program constructs a RegExp from strings: the run-time pattern compiler. */
    readonly compiler?: NativeRegExpPatternCompiler;
    /** (#8423) Whether the program gives a RegExp another matcher ({@link adoptRegExpMatcher}). */
    readonly recompiles: boolean;
  },
) {
  const { object, propMap, propEntry, compiler, recompiles } = inputs;
  const { carrier: matcher, matcher: createMatcher } = inputs.literals;
  const carrier = reserveSlotCarrier(tx, key + ":object", "$RegExpObject", object, [
    { name: "[[RegExpMatcher]]", type: { kind: "ref", typeIdx: matcher.typeIndex }, mutable: recompiles },
    // [[LegacyFeaturesEnabled]] and [[Realm]] in one: the realm's %RegExp.prototype%, or null where they are off.
    ...(recompiles
      ? [{ name: "[[Realm]]", type: { kind: "ref_null" as const, typeIdx: object.typeIndex }, mutable: true }]
      : []),
  ]);
  const recipe = declareNativeRealmRegExpResources(
    key,
    { matcher: matcher.key, createMatcher: createMatcher.key },
    compiler !== undefined,
  );
  const records = executeNativeResourceRecipe(tx, recipe, new Map([[matcher.key, matcher]]));
  /** (#8480) The field of the carrier that holds its matcher. */
  const matcherField = firstSlot(object);
  const wrap = requireNativeDeclaredReservation(records, key + ":wrap", "function");
  const create = requireNativeDeclaredReservation(records, createKey(key, createMatcher.key), "function");
  const isRegExp = requireNativeDeclaredReservation(records, key + ":is-regexp", "function");
  const construction = compiler && {
    compiler,
    construct: requireNativeDeclaredReservation(records, key + ":construct", "function"),
  };

  function fill(dependencies: {
    readonly initialize: FunctionReservation;
    readonly prototype: GlobalReservation;
    readonly lastIndexKey: readonly NeutralInstr[];
    readonly boxNumber: FunctionReservation;
    /** (#7699) What a construct body throws: its SyntaxError. */
    readonly construction: NativeRealmRegExpConstruction;
  }) {
    const { initialize, prototype, lastIndexKey, boxNumber } = dependencies;
    const types = { mapTypeIdx: propMap.typeIndex, entryTypeIdx: propEntry.typeIndex };
    const zero: readonly NeutralInstr[] = [
      { op: "f64.const", value: 0 },
      { op: "call", funcIdx: boxNumber.handle },
    ];
    // A new realm RegExp object over the matcher, its own `lastIndex` 0.
    tx.fillFunction(wrap, {
      locals: [],
      body: [
        { op: "call", funcIdx: initialize.handle },
        { op: "global.get", index: tx.physicalIndex(prototype) },
        ...asOrdinaryObject(object.typeIndex),
        ...filledStorageFields(
          knownPropertyTable(types, NATIVE_OBJECT_INITIAL_CAPACITY, [
            ["lastIndex", knownDataEntry(propEntry.typeIndex, lastIndexKey, zero, DESCRIPTOR_WORD.writable, 0)],
          ]),
          1,
          matcherField,
          REALM_BRAND.regexp,
        ),
        { op: "local.get", index: 0 },
        ...(recompiles
          ? ([
              { op: "global.get", index: tx.physicalIndex(prototype) },
              ...asOrdinaryObject(object.typeIndex),
            ] satisfies NeutralInstr[])
          : []),
        { op: "record.new", type: carrier.typeIndex },
        { op: "value.from_object" },
      ],
    });
    tx.fillFunction(create, {
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "call", funcIdx: createMatcher.handle },
        { op: "call", funcIdx: wrap.handle },
      ],
    });
    if (construction)
      tx.fillFunction(
        construction.construct,
        constructBody(construction.compiler, dependencies.construction, { carrier, matcherField }, wrap),
      );
    tx.fillFunction(isRegExp, {
      locals: [],
      body: [{ op: "local.get", index: 0 }, { op: "value.to_object" }, { op: "object.is", type: carrier.typeIndex }],
    });
  }
  return Object.freeze({
    recipe,
    carrier,
    matcher,
    matcherField,
    wrap,
    create,
    isRegExp,
    construct: construction?.construct,
    fill,
  });
}

type RegExpStorage = Pick<ReturnType<typeof reserveNativeRealmRegExpResources>, "carrier" | "matcherField">;
export interface RegExpBody {
  readonly locals: LocalDef[];
  readonly body: NeutralInstr[];
}

/** The realm RegExp of the operand `index`. */
const heldRegExp = ({ carrier }: RegExpStorage, index: number): NeutralInstr[] => [
  { op: "local.get", index },
  { op: "value.to_object" },
  { op: "object.as", type: carrier.typeIndex },
];

/** (#8423) The body of `js.object.regexp-adopt-matcher`: its operands are realm RegExps. */
export function adoptRegExpMatcher(regexp: RegExpStorage): RegExpBody {
  const { carrier, matcherField } = regexp;
  return {
    locals: [],
    body: [
      ...heldRegExp(regexp, 0),
      ...heldRegExp(regexp, 1),
      { op: "record.get", type: carrier.typeIndex, field: matcherField },
      { op: "record.set", type: carrier.typeIndex, field: matcherField },
      { op: "local.get", index: 0 },
    ],
  };
}

/**
 * (#9735) The body of `js.object.regexp-recompiles`: whether the operand is a RegExp that the running realm's %RegExp%
 * made for itself, as `prototype`, the realm's %RegExp.prototype%, tells.
 */
export function recompilesBody(regexp: RegExpStorage, prototype: readonly NeutralInstr[]): RegExpBody {
  const type = regexp.carrier.typeIndex;
  return {
    locals: [],
    body: [
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "object.is", type },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "i32" } },
        then: [
          ...heldRegExp(regexp, 0),
          { op: "record.get", type, field: regexp.matcherField + 1 },
          ...prototype,
          { op: "value.to_object" },
          { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
          { op: "object.same" },
        ],
        else: [{ op: "i32.const", value: 0 }],
      },
    ],
  };
}

/** (#9735) The body of `js.object.regexp-disown`: the RegExp of the operand, made for another newTarget than %RegExp%. */
export const disownRegExp = (regexp: RegExpStorage): RegExpBody => ({
  locals: [],
  body: [
    ...heldRegExp(regexp, 0),
    { op: "object.null", type: NO_OBJECT },
    { op: "record.set", type: regexp.carrier.typeIndex, field: regexp.matcherField + 1 },
    { op: "local.get", index: 0 },
  ],
});

export interface NativeRealmRegExpConstruction {
  readonly throwSyntax: () => NeutralInstr[];
}

/**
 * (#7699, #7808) Construct from a string or the private slots of a realm RegExp. A branded pattern and absent
 * flags reuse the compiled matcher with a fresh wrapper. Otherwise use the flag parse (a SyntaxError for an unknown or
 * repeated flag), the run-time compile (its SyntaxError, or `null` outside the compiler), then the realm object.
 */
function constructBody(
  compiler: NativeRegExpPatternCompiler,
  d: NativeRealmRegExpConstruction,
  { carrier, matcherField }: { readonly carrier: TypeReservation; readonly matcherField: number },
  wrap: FunctionReservation,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  const [bits, pattern, matcher] = [2, 3, 4];
  const wrapped: NeutralInstr[] = [
    { op: "local.get", index: matcher },
    { op: "object.non_null" },
    { op: "call", funcIdx: wrap.handle },
  ];
  const flat = (param: number): NeutralInstr[] => [
    { op: "local.get", index: param },
    { op: "value.to_object" },
    { op: "object.as", type: compiler.layout.anyStrTypeIdx },
    { op: "call", funcIdx: compiler.flatten.handle },
  ];
  const answerIf = (cond: NeutralInstr[], answer: NeutralInstr[]): NeutralInstr[] => [
    ...cond,
    { op: "if", blockType: { kind: "empty" }, then: [...answer, { op: "return" }], else: [] },
  ];
  // The matcher program is immutable after publication. Each wrapper owns its
  // own observable lastIndex and properties, even when it shares that program.
  const sourcePattern: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "object.is", type: carrier.typeIndex },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "local.get", index: 0 },
        { op: "value.to_object" },
        { op: "object.as", type: carrier.typeIndex },
        { op: "record.get", type: carrier.typeIndex, field: matcherField },
        { op: "local.set", index: matcher },
        ...answerIf(
          [
            { op: "local.get", index: 1 },
            { op: "value.to_object" },
            { op: "object.is", type: compiler.layout.anyStrTypeIdx },
            { op: "i32.eqz" },
          ],
          wrapped,
        ),
        { op: "local.get", index: matcher },
        { op: "record.get", type: compiler.carrier.typeIndex, field: REGEXP_ORIGINAL_SOURCE_FIELD },
        { op: "call", funcIdx: compiler.flatten.handle },
        { op: "local.set", index: pattern },
      ],
      else: [...flat(0), { op: "local.set", index: pattern }],
    },
  ];
  return {
    locals: [
      { name: "bits", type: { kind: "i32" } },
      { name: "pattern", type: { kind: "ref", typeIdx: compiler.layout.nativeStrTypeIdx } },
      { name: "matcher", type: { kind: "ref_null", typeIdx: compiler.carrier.typeIndex } },
    ],
    body: [
      ...sourcePattern,
      ...flat(1),
      { op: "call", funcIdx: compiler.flagBits.handle },
      { op: "local.tee", index: bits },
      { op: "i32.const", value: -1 },
      { op: "i32.eq" },
      { op: "if", blockType: { kind: "empty" }, then: d.throwSyntax(), else: [] },
      { op: "local.get", index: pattern },
      { op: "local.get", index: bits },
      { op: "call", funcIdx: compiler.driver.handle },
      { op: "local.tee", index: matcher },
      ...answerIf([{ op: "object.is_null" }], [{ op: "value.null" }]),
      ...structuredClone(wrapped),
    ],
  };
}

/** The parameter of a match function that holds ToNumber(lastIndex), which the shared core reads. */
const LAST_INDEX_PARAM = 2;

type RegExpKernel = Pick<
  BuiltinFunctionPropertyOperands,
  | "findOrdinary"
  | "entryTypeIdx"
  | "mapTypeIdx"
  | "defineData"
  | "objectTypeIdx"
  | "text"
  | "boxNumber"
  | "typeError"
  | "exceptionTag"
  | "undefinedGlobal"
  | "createNull"
  | "lengthKey"
  | "objects"
  | "state"
  | "initializer"
>;

function lastIndexAccess(kernel: RegExpKernel, allocate: (name: string, type: ValType) => number) {
  const entry = allocate("lastIndexEntry", { kind: "ref_null", typeIdx: kernel.entryTypeIdx });
  const value = allocate("newIndex", { kind: "externref" });

  return {
    read: (): NeutralInstr[] => [
      { op: "local.get", index: LAST_INDEX_PARAM },
      { op: "f64.const", value: 0 },
      { op: "f64.max" },
    ],
    // A branded wrapper always has its own non-configurable lastIndex data property.
    // Check writability at the first write. The template loop calls no user code.
    write: (next: readonly NeutralInstr[]): NeutralInstr[] => [
      { op: "local.get", index: entry },
      { op: "object.is_null" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          { op: "local.get", index: 0 },
          ...asOrdinaryObject(kernel.objectTypeIdx),
          ...kernel.text("lastIndex"),
          { op: "call", funcIdx: kernel.findOrdinary },
          { op: "local.set", index: entry },
          ...maskOwnDataEntryFlags(kernel.entryTypeIdx, entry, true),
          { op: "i32.const", value: DESCRIPTOR_WORD.writable },
          { op: "i32.ne" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: builtinTypeError(kernel, kernel.text("Cannot assign to read only property 'lastIndex'")),
          },
        ],
      },
      ...next,
      { op: "call", funcIdx: kernel.boxNumber },
      { op: "local.set", index: value },
      ...storeOwnDataValue(kernel.entryTypeIdx, entry, value),
      { op: "drop" },
    ],
  };
}

/** (#8150) The guard of %RegExp.prototype% the realm's RegExp VM reads, where the realm holds it guarded. */
function regExpPrototypeGuard(kernel: Pick<BuiltinFunctionBodyOperands, "objects" | "objectTypeIdx">) {
  const prototype = kernel.objects.find(({ id, guarded }) => id === REGEXP_PROTOTYPE_ID && guarded);
  return prototype ? { guard: { prototype: prototype.global, objectTypeIdx: kernel.objectTypeIdx } } : {};
}
/**
 * Attach the shared UTF-16 VM to the realm object's private matcher slot: RegExpBuiltinExec from the receiver, the
 * ToString'd subject and ToNumber(lastIndex), answering whether it matched (`__realm_regexp_match`, for `test`),
 * (#7715) its match Array (`__realm_regexp_exec`) or (#7700) String.prototype.replace's string for a fourth operand,
 * the replacement (`__realm_regexp_replace`); and (#7700) whether a RegExp is global as its `flags` read would see it
 * (`__realm_regexp_global`). Each is reserved where the program uses its contract.
 */
export function reserveNativeRealmRegExpMatch(
  tx: PhysicalModuleReservations,
  key: string,
  regexp: ReturnType<typeof reserveNativeRealmRegExpResources>,
  literals: ReturnType<typeof reserveNativeRegExpLiteralResources>,
  words: TypeReservation,
  flatten: NativeStringFlattenReservations,
  uses: {
    readonly test: boolean;
    readonly exec: boolean;
    readonly split: boolean;
    readonly replace: boolean;
    readonly global: boolean;
  },
  /** (#9545) Where the realm holds a legacy static of %RegExp%. */
  record?: NativeRealmRegExpLegacy["record"],
) {
  const { layout, types } = flatten.stringPack;
  const text = types.find((type) => type.typeIndex === layout.nativeStrDataTypeIdx);
  if (!text) throw new Error("native RegExp matcher requires UTF-16 storage");
  // A pattern made at run time may need the linear search; a literal's program tells.
  const linearSearch = regexp.construct !== undefined || literals.programs.some(mayNeedLinearSearch);
  const vm = reserveNativeStaticRegExpVm(
    tx,
    key,
    text,
    words,
    literals.programs,
    linearSearch,
    regexp.construct === undefined,
  );
  const EXT = { kind: "externref" } as const;
  const I32 = { kind: "i32" } as const;
  const matchSignature = (result: ValType) => ({ params: [EXT, EXT, { kind: "f64" } as const], results: [result] });
  const indexed =
    uses.test && regexp.construct !== undefined
      ? tx.reserveFunction(key + ":indexed-boolean", "__regexp_indexed_test", {
          params: [{ kind: "ref", typeIdx: words.typeIndex }, { kind: "ref", typeIdx: text.typeIndex }, I32, I32],
          results: [I32],
        })
      : undefined;
  const match = uses.test ? tx.reserveFunction(key + ":test", "__realm_regexp_match", matchSignature(I32)) : undefined;
  const exec = uses.exec ? tx.reserveFunction(key + ":exec", "__realm_regexp_exec", matchSignature(EXT)) : undefined;
  const { params } = matchSignature(EXT);
  const replace = uses.replace
    ? tx.reserveFunction(key + ":replace", "__realm_regexp_replace", { params: [...params, EXT], results: [EXT] })
    : undefined;
  const global = uses.global
    ? tx.reserveFunction(key + ":global", "__realm_regexp_global", { params: [EXT], results: [I32] })
    : undefined;
  const split = uses.split
    ? tx.reserveFunction(key + ":split", "__realm_regexp_split", matchSignature(EXT))
    : undefined;
  function fill(dependencies: {
    readonly kernel: RegExpKernel;
    readonly arrays?: NativeRealmArrays;
    readonly stepCapThrow: readonly NeutralInstr[];
    /** Read where the realm holds `replace`, whose rows hold its text. */
    readonly longestString: () => RegExpReplaceOperands["longest"];
    /** (#8847) Whether `exec` builds the match indices. */
    readonly indices: boolean;
  }): void {
    const { kernel, arrays, stepCapThrow, longestString, indices } = dependencies;
    const indexedWords = regexp.construct !== undefined;
    vm.fill(stepCapThrow, indexedWords, indexed?.handle);
    if (indexed) tx.fillFunction(indexed, buildIndexedBooleanTest(words.typeIndex, layout.nativeStrDataTypeIdx));
    if (split) {
      if (!arrays) throw new Error("native RegExp split requires realm arrays");
      tx.fillFunction(
        split,
        buildStringSplitDefinition(
          {
            strings: layout,
            flatten: flatten.flatten.handle,
            createArray: arrays.create.handle,
            arrays: arrays.dense.types,
          },
          {
            object: regexp.carrier.typeIndex,
            matcher: literals.carrier.typeIndex,
            matcherField: regexp.matcherField,
            array: words.typeIndex,
            search: vm.search.handle,
            undefinedValue: builtinUndefined(kernel),
            ...(record && { record }),
          },
        ),
      );
    }
    if (match)
      tx.fillFunction(
        match,
        builtinExecBody(
          kernel,
          params.length,
          ({ core, match: { matched } }) => [...core, { op: "local.get", index: matched }],
          indexedWords,
        ),
      );
    if (exec) {
      if (!arrays) throw new Error("native RegExp exec requires the realm's arrays");
      const { create, define, dense } = arrays;
      tx.fillFunction(
        exec,
        builtinExecBody(kernel, params.length, ({ core, match }, operands, allocate) => [
          ...core,
          ...regExpExecResult(
            {
              ...operands,
              input: [{ op: "local.get", index: 1 }],
              undefinedValue: builtinUndefined(kernel),
              key: kernel.text,
              boxNumber: kernel.boxNumber,
              createArray: create.handle,
              newArray: (filled, properties) =>
                newArray(
                  { ...dense.types, objectTypeIdx: kernel.objectTypeIdx, mapTypeIdx: kernel.mapTypeIdx },
                  {
                    prototype: readBuiltinRealmGlobal(kernel, heldPrototype(kernel.objects, "%Array.prototype%")),
                    lengthKey: kernel.lengthKey,
                    boxNumber: kernel.boxNumber,
                    filled,
                    entry: allocate("length-entry", { kind: "ref_null", typeIdx: dense.types.entryTypeIdx }),
                  },
                  properties,
                ),
              defineArray: define.handle,
              arrays: denseArrayOperations(dense),
              createNull: kernel.createNull,
              defineData: kernel.defineData,
              indices,
            },
            match,
            allocate,
          ),
        ]),
      );
    }
    if (replace)
      tx.fillFunction(
        replace,
        builtinExecBody(kernel, params.length + 1, (core, operands, allocate) =>
          regExpReplaceResult(
            {
              ...operands,
              replacement: flat(params.length),
              position: LAST_INDEX_PARAM,
              longest: longestString(),
            },
            core,
            allocate,
          ),
        ),
      );
    if (global)
      tx.fillFunction(
        global,
        regExpGlobalBody({
          object: regexp.carrier.typeIndex,
          matcherField: regexp.matcherField,
          carrier: literals.carrier.typeIndex,
          ...regExpPrototypeGuard(kernel),
        }),
      );
  }
  /** The flat string of the string parameter `index`. */
  function flat(index: number): NeutralInstr[] {
    return flattenStringParam(layout.anyStrTypeIdx, flatten.flatten.handle, index);
  }
  /**
   * One realm function of `parameters` parameters: brand cast and flatten, then `tail`, which places the shared
   * RegExpBuiltinExec (`core`, reading `lastIndex` from `LAST_INDEX_PARAM`) and reads the match it leaves.
   */
  function builtinExecBody(
    kernel: Parameters<typeof fill>[0]["kernel"],
    parameters: number,
    tail: (
      exec: { readonly core: readonly NeutralInstr[]; readonly match: RegExpBuiltinMatch },
      operands: Omit<RegExpBuiltinExecOperands, "search">,
      allocate: (name: string, type: ValType) => number,
    ) => NeutralInstr[],
    allowEmptyIndexedCaptures = false,
  ): { locals: LocalDef[]; body: NeutralInstr[] } {
    const locals: LocalDef[] = [];
    const core: NeutralInstr[] = [];
    const allocate = (name: string, type: ValType) => locals.push({ name, type }) + parameters - 1;
    const matcher = allocate("matcher", { kind: "ref", typeIdx: literals.carrier.typeIndex });
    const subject = allocate("subject", { kind: "ref", typeIdx: layout.nativeStrTypeIdx });
    const body: NeutralInstr[] = [
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "object.as", type: regexp.carrier.typeIndex },
      { op: "record.get", type: regexp.carrier.typeIndex, field: regexp.matcherField },
      { op: "local.set", index: matcher },
      ...flat(1),
      { op: "local.set", index: subject },
    ];
    const operands = {
      regexp: matcher,
      subject,
      carrier: literals.carrier.typeIndex,
      flatString: layout.nativeStrTypeIdx,
      words: words.typeIndex,
      units: layout.nativeStrDataTypeIdx,
    };
    const result = emitRegExpBuiltinExec(
      { ...operands, search: vm.search.handle },
      {
        prepare: (...instructions) => body.push(...instructions),
        emit: (...instructions) => core.push(...instructions),
        local: allocate,
        acquireCaptures: (slots) => {
          const captures = allocate("captures", { kind: "ref", typeIdx: words.typeIndex });
          // Each search initializes its own slots, including absent groups. A miss reads none.
          const ordinary: NeutralInstr[] = [
            { op: "local.get", index: slots },
            { op: "sequence.new_default", type: words.typeIndex },
          ];
          const captureArray = allowEmptyIndexedCaptures
            ? indexedBooleanCaptureArray(
                operands,
                allocate("indexedProgram", { kind: "ref", typeIdx: words.typeIndex }),
                tx.physicalIndex(vm.emptyCaptures),
                ordinary,
              )
            : ordinary;
          body.push(...captureArray, { op: "local.set", index: captures });
          return captures;
        },
        ...(record && { matchedFrom: (start) => record({ matcher, subject, start }) }),
        lastIndex: lastIndexAccess(kernel, allocate),
      },
    );
    body.push(...tail({ core, match: result }, operands, allocate));
    return { locals, body };
  }
  return Object.freeze({
    match,
    indexed: indexed && {
      matcherField: regexp.matcherField,
      carrier: literals.carrier.typeIndex,
      words: words.typeIndex,
      flatString: layout.nativeStrTypeIdx,
      hashedString: layout.hashedStrTypeIdx,
      test: indexed.handle,
      ...(record && { record }),
    },
    search: vm.search,
    exec,
    split,
    replace,
    global,
    fill,
    globals: vm.globals,
    types: vm.types,
    functions: Object.freeze([
      ...vm.functions,
      ...[match, indexed, exec, split, replace, global].filter((f) => f !== undefined),
    ]),
  });
}
