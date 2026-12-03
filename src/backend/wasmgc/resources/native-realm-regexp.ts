// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  REALM_BRAND,
  REGEXP_PROTOTYPE_ID,
  REGEXP_PROTOTYPE_SOURCE,
  REGEXP_SOURCE_GETTER_ID,
} from "../../../runtime/contracts/native-realm-catalog.js";
import { RE_FIELD_SOURCE } from "../../../runtime/wasmgc/values/regexp-carrier-layouts.js";
import { buildRegExpAccessorBody } from "../../../runtime/wasmgc/values/regexp-accessor-bodies.js";
import type { BuiltinFunctionPropertyOperands } from "../../../runtime/wasmgc/values/builtin-function-property-bodies.js";
import { asOrdinaryObject } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { createOpenObjectSubtypeDeclaration } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  NATIVE_OBJECT_INITIAL_CAPACITY,
  ordinaryObjectStorageFields,
} from "../../../runtime/wasmgc/values/ordinary-object-storage-bodies.js";
import { DESCRIPTOR_WORD } from "../../../shared/contracts/descriptor-word.js";
import {
  builtinFailure,
  builtinTypeError,
  builtinUndefined,
  type BuiltinFunctionBodyOperands,
} from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { buildSourceObjectSetDefinition } from "../../../runtime/wasmgc/values/source-object-bodies.js";
import {
  emitRegExpBuiltinExec,
  type RegExpBuiltinExecOperands,
  type RegExpBuiltinMatch,
} from "../../../runtime/wasmgc/values/regexp-test-body.js";
import { regExpExecResult } from "../../../runtime/wasmgc/values/realm-regexp-result.js";
import type { NativeRealmArrays } from "./native-realm-arrays.js";
import { reserveNativeStaticRegExpVm } from "./native-regexp-vm.js";
import type { NativeRegExpPatternCompiler } from "./native-regexp-pattern-compiler.js";
import { RE_FLAG_D } from "../../../runtime/contracts/regexp-bytecode.js";
import type { reserveNativeRegExpLiteralResources } from "./native-regexp-literals.js";
import type { NativeStringFlattenReservations } from "./native-string-flatten.js";
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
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

export const REALM_REGEXP_MATCHER_FIELD = 6;

const LAST_INDEX_DESCRIPTOR =
  DESCRIPTOR_WORD.writable |
  DESCRIPTOR_WORD.writableSpecified |
  DESCRIPTOR_WORD.enumerableSpecified |
  DESCRIPTOR_WORD.configurableSpecified |
  DESCRIPTOR_WORD.hasValue;

export function declareNativeRealmRegExpResources(
  key: string,
  keys: { readonly object: string; readonly propMap: string; readonly matcher: string },
  constructs: boolean,
): NativeResourceRecipe {
  const objectKey = key + ":object";
  const declarations: NativeStringValueDeclaration[] = [
    {
      key: objectKey,
      role: ["realm-regexp", "object"],
      space: "type",
      shape: createOpenObjectSubtypeDeclaration("$RegExpObject", keys, {
        name: "[[RegExpMatcher]]",
        type: { kind: "ref", typeKey: keys.matcher },
        mutable: false,
      }),
    },
    {
      key: key + ":create",
      role: ["realm-regexp", "create"],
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
    readonly matcher: TypeReservation;
    /** (#7699) Where the program constructs a RegExp from strings: the run-time pattern compiler. */
    readonly compiler?: NativeRegExpPatternCompiler;
  },
) {
  const { object, propMap, matcher, compiler } = inputs;
  const recipe = declareNativeRealmRegExpResources(
    key,
    { object: object.key, propMap: propMap.key, matcher: matcher.key },
    compiler !== undefined,
  );
  const records = executeNativeResourceRecipe(tx, recipe, new Map([object, propMap, matcher].map((t) => [t.key, t])));
  const carrier = requireNativeDeclaredReservation(records, key + ":object", "type");
  const create = requireNativeDeclaredReservation(records, key + ":create", "function");
  const isRegExp = requireNativeDeclaredReservation(records, key + ":is-regexp", "function");
  const construction = compiler && {
    compiler,
    construct: requireNativeDeclaredReservation(records, key + ":construct", "function"),
  };

  function fill(dependencies: {
    readonly initialize: FunctionReservation;
    readonly prototype: GlobalReservation;
    readonly createMatcher: FunctionReservation;
    readonly lastIndexKey: readonly Instr[];
    readonly boxNumber: FunctionReservation;
    readonly defineData: FunctionReservation;
    /** (#7699) What a construct body throws and answers: its SyntaxError's throw and its `undefined`. */
    readonly construction: NativeRealmRegExpConstruction;
  }) {
    const { initialize, prototype, createMatcher, lastIndexKey, boxNumber, defineData } = dependencies;
    /** The realm RegExp object over the matcher `matcher` leaves, its own `lastIndex` 0, through the local `local`. */
    const realmObject = (matcher: readonly Instr[], local: number): Instr[] => [
      { op: "call", funcIdx: initialize.handle },
      { op: "global.get", index: tx.physicalIndex(prototype) },
      ...asOrdinaryObject(object.typeIndex),
      ...ordinaryObjectStorageFields(propMap.typeIndex, NATIVE_OBJECT_INITIAL_CAPACITY, REALM_BRAND.regexp),
      ...matcher,
      { op: "struct.new", typeIdx: carrier.typeIndex },
      { op: "extern.convert_any" },
      { op: "local.tee", index: local },
      ...structuredClone(lastIndexKey),
      { op: "f64.const", value: 0 },
      { op: "call", funcIdx: boxNumber.handle },
      { op: "f64.const", value: LAST_INDEX_DESCRIPTOR },
      { op: "call", funcIdx: defineData.handle },
      { op: "local.get", index: local },
    ];
    tx.fillFunction(create, {
      locals: [{ name: "regexp", type: { kind: "externref" } }],
      body: realmObject(
        [
          { op: "local.get", index: 0 },
          { op: "call", funcIdx: createMatcher.handle },
        ],
        1,
      ),
    });
    if (construction)
      tx.fillFunction(
        construction.construct,
        constructBody(construction.compiler, dependencies.construction, realmObject),
      );
    tx.fillFunction(isRegExp, {
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "any.convert_extern" },
        { op: "ref.test", typeIdx: carrier.typeIndex },
      ],
    });
  }
  return Object.freeze({ recipe, carrier, matcher, create, isRegExp, construct: construction?.construct, fill });
}

export interface NativeRealmRegExpConstruction {
  readonly throwSyntax: () => Instr[];
  readonly undefinedValue: () => Instr[];
}

/**
 * (#7699) `__realm_regexp_construct(pattern, flags)` over two strings: the flag parse (a SyntaxError for an unknown or
 * repeated flag), the run-time compile (its SyntaxError, or `null` outside the compiler), then the realm object. Where
 * the realm's `exec` builds no `groups` or `indices` (the compiler's `mayNameGroup`), a `d` flag or a pattern that may
 * name a group answers `undefined`, so the caller's abort names that cause apart from the compiler's `null`.
 */
function constructBody(
  compiler: NativeRegExpPatternCompiler,
  d: NativeRealmRegExpConstruction,
  realmObject: (matcher: readonly Instr[], local: number) => Instr[],
): { locals: LocalDef[]; body: Instr[] } {
  const [bits, pattern, matcher, regexp] = [2, 3, 4, 5];
  const flat = (param: number): Instr[] => [
    { op: "local.get", index: param },
    { op: "any.convert_extern" },
    { op: "ref.cast", typeIdx: compiler.layout.anyStrTypeIdx },
    { op: "call", funcIdx: compiler.flatten.handle },
  ];
  const answerIf = (cond: Instr[], answer: Instr[]): Instr[] => [
    ...cond,
    { op: "if", blockType: { kind: "empty" }, then: [...answer, { op: "return" }], else: [] },
  ];
  return {
    locals: [
      { name: "bits", type: { kind: "i32" } },
      { name: "pattern", type: { kind: "ref", typeIdx: compiler.layout.nativeStrTypeIdx } },
      { name: "matcher", type: { kind: "ref_null", typeIdx: compiler.carrier.typeIndex } },
      { name: "regexp", type: { kind: "externref" } },
    ],
    body: [
      ...flat(1),
      { op: "call", funcIdx: compiler.flagBits.handle },
      { op: "local.tee", index: bits },
      { op: "i32.const", value: -1 },
      { op: "i32.eq" },
      { op: "if", blockType: { kind: "empty" }, then: d.throwSyntax(), else: [] },
      ...flat(0),
      { op: "local.set", index: pattern },
      ...(compiler.mayNameGroup
        ? answerIf(
            [
              { op: "local.get", index: bits },
              { op: "i32.const", value: RE_FLAG_D },
              { op: "i32.and" },
              { op: "local.get", index: pattern },
              { op: "call", funcIdx: compiler.mayNameGroup.handle },
              { op: "i32.or" },
            ],
            d.undefinedValue(),
          )
        : []),
      { op: "local.get", index: pattern },
      { op: "local.get", index: bits },
      { op: "call", funcIdx: compiler.driver.handle },
      { op: "local.tee", index: matcher },
      ...answerIf([{ op: "ref.is_null" }], [{ op: "ref.null.extern" }]),
      ...realmObject([{ op: "local.get", index: matcher }, { op: "ref.as_non_null" }], regexp),
    ],
  };
}

/**
 * Attach the shared UTF-16 VM to the realm object's private matcher slot: RegExpBuiltinExec from the receiver, the
 * ToString'd subject and ToNumber(lastIndex), answering whether it matched (`__realm_regexp_match`, for `test`) or
 * (#7715) its match Array (`__realm_regexp_exec`), each where the program uses that contract.
 */
export function reserveNativeRealmRegExpMatch(
  tx: PhysicalModuleReservations,
  key: string,
  regexp: ReturnType<typeof reserveNativeRealmRegExpResources>,
  literals: ReturnType<typeof reserveNativeRegExpLiteralResources>,
  words: TypeReservation,
  flatten: NativeStringFlattenReservations,
  uses: { readonly test: boolean; readonly exec: boolean },
) {
  const { layout, types } = flatten.stringPack;
  const text = types.find((type) => type.typeIndex === layout.nativeStrDataTypeIdx);
  if (!text) throw new Error("native RegExp matcher requires UTF-16 storage");
  const vm = reserveNativeStaticRegExpVm(tx, key, text, words);
  const EXT = { kind: "externref" } as const;
  const I32 = { kind: "i32" } as const;
  const matchSignature = (result: ValType) => ({ params: [EXT, EXT, { kind: "f64" } as const], results: [result] });
  const match = uses.test ? tx.reserveFunction(key + ":test", "__realm_regexp_match", matchSignature(I32)) : undefined;
  const setProperty = tx.reserveFunction(key + ":set", "__realm_regexp_set", {
    params: [EXT, EXT, EXT, EXT],
    results: [I32],
  });
  const exec = uses.exec ? tx.reserveFunction(key + ":exec", "__realm_regexp_exec", matchSignature(EXT)) : undefined;
  function fill(dependencies: {
    readonly kernel: Parameters<typeof buildSourceObjectSetDefinition>[0] &
      Pick<BuiltinFunctionBodyOperands, "text" | "boxNumber" | "typeError" | "exceptionTag" | "undefinedGlobal">;
    readonly arrays?: NativeRealmArrays;
    readonly stepCapThrow: readonly Instr[];
  }): void {
    const { kernel, arrays, stepCapThrow } = dependencies;
    vm.fill(stepCapThrow);
    tx.fillFunction(setProperty, buildSourceObjectSetDefinition(kernel, arrays?.define.handle));
    if (match)
      tx.fillFunction(
        match,
        builtinExecBody(kernel, ({ matched }) => [{ op: "local.get", index: matched }]),
      );
    if (exec) {
      if (!arrays?.indexKey) throw new Error("native RegExp exec requires the realm's arrays");
      const { create, define, indexKey } = arrays;
      tx.fillFunction(
        exec,
        builtinExecBody(kernel, (result, operands, allocate) =>
          regExpExecResult(
            {
              ...operands,
              input: [{ op: "local.get", index: 1 }],
              undefinedValue: builtinUndefined(kernel),
              key: kernel.text,
              boxNumber: kernel.boxNumber,
              createArray: create.handle,
              defineArray: define.handle,
              indexKey: indexKey.handle,
            },
            result,
            allocate,
          ),
        ),
      );
    }
  }
  /** One realm function: brand cast and flatten, the shared RegExpBuiltinExec, then `tail` over its match. */
  function builtinExecBody(
    kernel: Parameters<typeof fill>[0]["kernel"],
    tail: (
      result: RegExpBuiltinMatch,
      operands: Omit<RegExpBuiltinExecOperands, "search">,
      allocate: (name: string, type: ValType) => number,
    ) => Instr[],
  ): { locals: LocalDef[]; body: Instr[] } {
    const locals: LocalDef[] = [];
    const body: Instr[] = [];
    const allocate = (name: string, type: ValType) => locals.push({ name, type }) + 2;
    const matcher = allocate("matcher", { kind: "ref", typeIdx: literals.carrier.typeIndex });
    const subject = allocate("subject", { kind: "ref", typeIdx: layout.nativeStrTypeIdx });
    body.push(
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: regexp.carrier.typeIndex },
      { op: "struct.get", typeIdx: regexp.carrier.typeIndex, fieldIdx: REALM_REGEXP_MATCHER_FIELD },
      { op: "local.set", index: matcher },
      { op: "local.get", index: 1 },
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: layout.anyStrTypeIdx },
      { op: "call", funcIdx: flatten.flatten.handle },
      { op: "local.set", index: subject },
    );
    const operands = {
      regexp: matcher,
      subject,
      carrier: literals.carrier.typeIndex,
      flatString: layout.nativeStrTypeIdx,
      words: words.typeIndex,
    };
    const result = emitRegExpBuiltinExec(
      { ...operands, search: vm.search.handle },
      {
        emit: (...instructions) => body.push(...instructions),
        local: allocate,
        acquireCaptures: (slots) => {
          const captures = allocate("captures", { kind: "ref", typeIdx: words.typeIndex });
          body.push(
            { op: "i32.const", value: -1 },
            { op: "local.get", index: slots },
            { op: "array.new", typeIdx: words.typeIndex },
            { op: "local.set", index: captures },
          );
          return captures;
        },
        lastIndex: {
          read: () => [{ op: "local.get", index: 2 }, { op: "f64.const", value: 0 }, { op: "f64.max" }],
          write: (next) => [
            { op: "local.get", index: 0 },
            ...kernel.text("lastIndex"),
            ...next,
            { op: "call", funcIdx: kernel.boxNumber },
            { op: "local.get", index: 0 },
            { op: "call", funcIdx: setProperty.handle },
            { op: "i32.eqz" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: builtinTypeError(kernel, kernel.text("Cannot assign to read only property 'lastIndex'")),
              else: [],
            },
          ],
        },
      },
    );
    body.push(...tail(result, operands, allocate));
    return { locals, body };
  }
  return Object.freeze({
    match,
    exec,
    fill,
    globals: vm.globals,
    types: vm.types,
    functions: Object.freeze([...vm.functions, setProperty, ...(match ? [match] : []), ...(exec ? [exec] : [])]),
  });
}

/**
 * (#7739) %RegExp.prototype%'s `source` getter `__realm_regexp_source(this)`, the algorithm its kernel entry calls
 * (`NativeBuiltinFunctionDependencies.algorithms`). A realm RegExp's matcher holds EscapeRegExpPattern's text, a
 * literal's from the compile-time table and a constructed one's from the run-time escape, so the getter reads it.
 */
export function reserveNativeRealmRegExpAccessors(tx: PhysicalModuleReservations, key: string) {
  const EXT = { kind: "externref" } as const;
  const source = tx.reserveFunction(key + ":source", "__realm_regexp_source", { params: [EXT], results: [EXT] });
  /** `regexp`: where the realm creates RegExp objects, their resources. */
  function fill(
    kernel: BuiltinFunctionPropertyOperands,
    regexp?: Pick<ReturnType<typeof reserveNativeRealmRegExpResources>, "carrier" | "matcher">,
  ): void {
    tx.fillFunction(
      source,
      buildRegExpAccessorBody({
        ...(regexp && {
          regexp: {
            carrierTypeIdx: regexp.carrier.typeIndex,
            read: [
              { op: "struct.get", typeIdx: regexp.carrier.typeIndex, fieldIdx: REALM_REGEXP_MATCHER_FIELD },
              { op: "struct.get", typeIdx: regexp.matcher.typeIndex, fieldIdx: RE_FIELD_SOURCE },
              { op: "extern.convert_any" },
            ],
          },
        }),
        prototype: kernel.objects.find(({ id }) => id === REGEXP_PROTOTYPE_ID)!.global,
        sameValue: kernel.sameValue,
        prototypeAnswer: kernel.text(REGEXP_PROTOTYPE_SOURCE),
        incompatible: builtinFailure(kernel),
      }),
    );
  }
  return Object.freeze({
    algorithms: Object.freeze({ [REGEXP_SOURCE_GETTER_ID]: source }),
    functions: Object.freeze([source]),
    fill,
  });
}
