// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { REALM_BRAND } from "../../../runtime/contracts/native-realm-catalog.js";
import { asOrdinaryObject } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { createOpenObjectSubtypeDeclaration } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  NATIVE_OBJECT_INITIAL_CAPACITY,
  ordinaryObjectStorageFields,
} from "../../../runtime/wasmgc/values/ordinary-object-storage-bodies.js";
import { DESCRIPTOR_WORD } from "../../../shared/contracts/descriptor-word.js";
import {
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
import { regExpReplaceResult } from "../../../runtime/wasmgc/values/realm-regexp-replace.js";
import { regExpGlobalBody } from "../../../runtime/wasmgc/values/regexp-shared-instrs.js";
import type { NativeRealmArrays } from "./native-realm-arrays.js";
import { reserveNativeStaticRegExpVm } from "./native-regexp-vm.js";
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
  },
) {
  const { object, propMap, matcher } = inputs;
  const recipe = declareNativeRealmRegExpResources(key, {
    object: object.key,
    propMap: propMap.key,
    matcher: matcher.key,
  });
  const records = executeNativeResourceRecipe(tx, recipe, new Map([object, propMap, matcher].map((t) => [t.key, t])));
  const carrier = requireNativeDeclaredReservation(records, key + ":object", "type");
  const create = requireNativeDeclaredReservation(records, key + ":create", "function");
  const isRegExp = requireNativeDeclaredReservation(records, key + ":is-regexp", "function");

  function fill(dependencies: {
    readonly initialize: FunctionReservation;
    readonly prototype: GlobalReservation;
    readonly createMatcher: FunctionReservation;
    readonly lastIndexKey: readonly Instr[];
    readonly boxNumber: FunctionReservation;
    readonly defineData: FunctionReservation;
  }) {
    const { initialize, prototype, createMatcher, lastIndexKey, boxNumber, defineData } = dependencies;
    tx.fillFunction(create, {
      locals: [{ name: "regexp", type: { kind: "externref" } }],
      body: [
        { op: "call", funcIdx: initialize.handle },
        { op: "global.get", index: tx.physicalIndex(prototype) },
        ...asOrdinaryObject(object.typeIndex),
        ...ordinaryObjectStorageFields(propMap.typeIndex, NATIVE_OBJECT_INITIAL_CAPACITY, REALM_BRAND.regexp),
        { op: "local.get", index: 0 },
        { op: "call", funcIdx: createMatcher.handle },
        { op: "struct.new", typeIdx: carrier.typeIndex },
        { op: "extern.convert_any" },
        { op: "local.tee", index: 1 },
        ...lastIndexKey,
        { op: "f64.const", value: 0 },
        { op: "call", funcIdx: boxNumber.handle },
        { op: "f64.const", value: LAST_INDEX_DESCRIPTOR },
        { op: "call", funcIdx: defineData.handle },
        { op: "local.get", index: 1 },
      ],
    });
    tx.fillFunction(isRegExp, {
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "any.convert_extern" },
        { op: "ref.test", typeIdx: carrier.typeIndex },
      ],
    });
  }
  return Object.freeze({ recipe, carrier, create, isRegExp, fill });
}

/** The parameter of a match function that holds ToNumber(lastIndex), which the shared core reads. */
const LAST_INDEX_PARAM = 2;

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
  uses: { readonly test: boolean; readonly exec: boolean; readonly replace: boolean; readonly global: boolean },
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
  const { params } = matchSignature(EXT);
  const replace = uses.replace
    ? tx.reserveFunction(key + ":replace", "__realm_regexp_replace", { params: [...params, EXT], results: [EXT] })
    : undefined;
  const global = uses.global
    ? tx.reserveFunction(key + ":global", "__realm_regexp_global", { params: [EXT], results: [I32] })
    : undefined;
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
        builtinExecBody(kernel, params.length, ({ core, match: { matched } }) => [
          ...core,
          { op: "local.get", index: matched },
        ]),
      );
    if (exec) {
      if (!arrays?.indexKey) throw new Error("native RegExp exec requires the realm's arrays");
      const { create, define, indexKey } = arrays;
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
              defineArray: define.handle,
              indexKey: indexKey.handle,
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
              units: layout.nativeStrDataTypeIdx,
              position: LAST_INDEX_PARAM,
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
          matcherField: REALM_REGEXP_MATCHER_FIELD,
          carrier: literals.carrier.typeIndex,
        }),
      );
  }
  /** The flat string of the string parameter `index`. */
  function flat(index: number): Instr[] {
    return [
      { op: "local.get", index },
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: layout.anyStrTypeIdx },
      { op: "call", funcIdx: flatten.flatten.handle },
    ];
  }
  /**
   * One realm function of `parameters` parameters: brand cast and flatten, then `tail`, which places the shared
   * RegExpBuiltinExec (`core`, reading `lastIndex` from `LAST_INDEX_PARAM`) and reads the match it leaves.
   */
  function builtinExecBody(
    kernel: Parameters<typeof fill>[0]["kernel"],
    parameters: number,
    tail: (
      exec: { readonly core: readonly Instr[]; readonly match: RegExpBuiltinMatch },
      operands: Omit<RegExpBuiltinExecOperands, "search">,
      allocate: (name: string, type: ValType) => number,
    ) => Instr[],
  ): { locals: LocalDef[]; body: Instr[] } {
    const locals: LocalDef[] = [];
    const core: Instr[] = [];
    const allocate = (name: string, type: ValType) => locals.push({ name, type }) + parameters - 1;
    const matcher = allocate("matcher", { kind: "ref", typeIdx: literals.carrier.typeIndex });
    const subject = allocate("subject", { kind: "ref", typeIdx: layout.nativeStrTypeIdx });
    const body: Instr[] = [
      { op: "local.get", index: 0 },
      { op: "any.convert_extern" },
      { op: "ref.cast", typeIdx: regexp.carrier.typeIndex },
      { op: "struct.get", typeIdx: regexp.carrier.typeIndex, fieldIdx: REALM_REGEXP_MATCHER_FIELD },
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
    };
    const result = emitRegExpBuiltinExec(
      { ...operands, search: vm.search.handle },
      {
        emit: (...instructions) => core.push(...instructions),
        local: allocate,
        acquireCaptures: (slots) => {
          const captures = allocate("captures", { kind: "ref", typeIdx: words.typeIndex });
          core.push(
            { op: "i32.const", value: -1 },
            { op: "local.get", index: slots },
            { op: "array.new", typeIdx: words.typeIndex },
            { op: "local.set", index: captures },
          );
          return captures;
        },
        lastIndex: {
          read: () => [{ op: "local.get", index: LAST_INDEX_PARAM }, { op: "f64.const", value: 0 }, { op: "f64.max" }],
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
    body.push(...tail({ core, match: result }, operands, allocate));
    return { locals, body };
  }
  return Object.freeze({
    match,
    exec,
    replace,
    global,
    fill,
    globals: vm.globals,
    types: vm.types,
    functions: Object.freeze([
      ...vm.functions,
      setProperty,
      ...[match, exec, replace, global].filter((f) => f !== undefined),
    ]),
  });
}
