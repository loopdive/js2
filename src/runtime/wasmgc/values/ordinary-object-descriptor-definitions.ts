// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { orProxyTest } from "./proxy-realm-bodies.js";
import { builtinUndefined } from "./builtin-function-bodies.js";
import type { FuncHandle, GlobalHandle, LocalDef, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { buildOrdinaryObjectDataDescriptorBody } from "./ordinary-object-descriptor-data.js";
import {
  buildOrdinaryObjectAccessorDescriptorBody,
  type OrdinaryAccessorDescriptorResources,
} from "./ordinary-object-descriptor-accessor.js";
import {
  descriptorFlagBit,
  descriptorTypeError,
  ifArrayBrand,
  type OrdinaryDescriptorResources,
  type OrdinaryDescriptorErrors,
} from "./ordinary-object-descriptor-common.js";
import { buildClosureUndefinedTest } from "./closure-receiver-bodies.js";
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";

/** Exact local coordinates of the retained return-object donor bodies. */
function locals(d: OrdinaryDescriptorResources): LocalDef[] {
  return [
    { name: "o", type: { kind: "ref_null", typeIdx: d.objectTypeIdx } },
    { name: "any", type: { kind: "anyref" } },
    ...["cap", "load", "nflags", "hf", "seq"].map((name) => ({ name, type: { kind: "i32" } as const })),
    { name: "e", type: { kind: "ref_null", typeIdx: d.propEntryTypeIdx } },
    { name: "efl", type: { kind: "i32" } },
  ];
}
/** (#8902) Where the realm holds TypedArrays: their carrier, and `(object, key, value, word) -> defined` of an element. */
export interface TypedArrayDefine {
  readonly carrierTypeIdx: TypeHandle;
  readonly defineIdx: FuncHandle;
}
/** A TypedArray's element key is defined on its buffer, never as an entry, which the walks over own keys would list too. */
const elementDefine = ({ carrierTypeIdx, defineIdx }: TypedArrayDefine): NeutralInstr[] => [
  { op: "local.get", index: 0 },
  { op: "value.to_object" },
  { op: "object.is", type: carrierTypeIdx },
  {
    op: "if",
    blockType: { kind: "empty" },
    then: [
      ...[0, 1, 2, 3].map((index): NeutralInstr => ({ op: "local.get", index })),
      { op: "call", funcIdx: defineIdx },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "local.get", index: 0 }, { op: "return" }] },
    ],
  },
];
export function buildOrdinaryDataDescriptorDefinition(
  d: OrdinaryDescriptorResources,
  undefinedAnyValue: readonly NeutralInstr[],
  typedArrays?: TypedArrayDefine,
) {
  return {
    locals: locals(d),
    body: [
      ...(typedArrays ? elementDefine(typedArrays) : []),
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "local.set", index: 5 },
      ...buildOrdinaryObjectDataDescriptorBody(d, undefinedAnyValue),
    ] as NeutralInstr[],
  };
}
export function buildOrdinaryAccessorDescriptorDefinition(d: OrdinaryAccessorDescriptorResources) {
  return {
    locals: [
      ...locals(d),
      { name: "getSpec", type: { kind: "i32" } as const },
      { name: "setSpec", type: { kind: "i32" } as const },
    ],
    body: [
      { op: "local.get", index: 0 },
      { op: "value.to_object" },
      { op: "local.set", index: 6 },
      ...buildOrdinaryObjectAccessorDescriptorBody(d),
    ] as NeutralInstr[],
  };
}

export interface OrdinaryDescriptorCallBindings {
  readonly objectTypeIdx: TypeHandle;
  readonly anyValueTypeIdx: TypeHandle;
  readonly closureRootTypeIdx: TypeHandle;
  /** (#8602) The realm's proxy carrier, where it holds proxies: the caller tested that a proxy half is callable. */
  readonly proxyTypeIdx?: number;
  readonly undefinedGlobalIdx: GlobalHandle;
  readonly dataIdx: FuncHandle;
  readonly accessorIdx: FuncHandle;
  /** Receiver/mask/callable validation literals, not prebuilt semantic arms. */
  readonly errors: OrdinaryDescriptorErrors;
  /**
   * (#7354 A1) Where the realm holds arrays: its ArrayDefineOwnProperty `(o, key, value, get, set, word, throw) -> i32`
   * (`realm-array-bodies.ts`), which an object carrying the Array exotic brand defines through instead.
   */
  readonly arrayDefineIdx?: FuncHandle;
}
const undefinedValue = (d: OrdinaryDescriptorCallBindings) =>
  builtinUndefined({ undefinedGlobal: d.undefinedGlobalIdx });
/**
 * (#7354 A1) An array target defines through the realm's ArrayDefineOwnProperty, throwing on a rejection (the pack's
 * defines are DefinePropertyOrThrow), and the boundary returns; `operands` are its value, getter and setter.
 */
function arrayDefine(
  d: OrdinaryDescriptorCallBindings,
  operands: readonly NeutralInstr[],
  word: number,
): NeutralInstr[] {
  if (d.arrayDefineIdx === undefined) return [];
  const array: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "local.get", index: 1 },
    ...operands,
    { op: "local.get", index: word },
    { op: "i32.const", value: 1 },
    { op: "call", funcIdx: d.arrayDefineIdx },
    { op: "drop" },
    { op: "return" },
  ];
  return ifArrayBrand(d.objectTypeIdx, [{ op: "local.get", index: 0 }], { kind: "empty" }, array, []);
}
function preflight(d: OrdinaryDescriptorCallBindings, flagLocal: number, allowed: number): NeutralInstr[] {
  return [
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "object.is", type: d.objectTypeIdx },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: descriptorTypeError(d.errors, 0) },
    // Reject NaN, fractional, negative or undeclared bits before trapping conversion.
    { op: "local.get", index: flagLocal },
    { op: "f64.const", value: 0 },
    { op: "f64.ge" },
    { op: "local.get", index: flagLocal },
    { op: "f64.const", value: allowed },
    { op: "f64.le" },
    { op: "i32.and" },
    { op: "local.get", index: flagLocal },
    { op: "f64.trunc" },
    { op: "local.get", index: flagLocal },
    { op: "f64.eq" },
    { op: "i32.and" },
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: descriptorTypeError(d.errors, 1) },
    { op: "local.get", index: flagLocal },
    { op: "i32.trunc_f64_s" },
    { op: "i32.const", value: ~allowed },
    { op: "i32.and" },
    { op: "if", blockType: { kind: "empty" }, then: descriptorTypeError(d.errors, 1) },
  ];
}

/** Canonical void ABI. The donor's return object is consumed, never misbound as void. */
export function buildOrdinaryDefineDataDefinition(d: OrdinaryDescriptorCallBindings): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  return {
    locals: [{ name: "flags", type: { kind: "i32" } }],
    body: [
      ...preflight(d, 3, FULL_DATA_DESCRIPTOR),
      { op: "local.get", index: 3 },
      { op: "i32.trunc_f64_s" },
      { op: "local.set", index: 4 },
      ...descriptorFlagBit(4, 128),
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [...undefinedValue(d), { op: "local.set", index: 2 }],
      },
      ...arrayDefine(d, [{ op: "local.get", index: 2 }, { op: "value.null" }, { op: "value.null" }], 3),
      { op: "local.get", index: 0 },
      { op: "local.get", index: 1 },
      { op: "local.get", index: 2 },
      { op: "local.get", index: 4 },
      { op: "f64.convert_i32_s" },
      { op: "call", funcIdx: d.dataIdx },
      { op: "drop" },
    ],
  };
}

function normalizeHalf(d: OrdinaryDescriptorCallBindings, local: number, bit: number): NeutralInstr[] {
  return [
    { op: "local.get", index: 4 },
    { op: "i32.trunc_f64_s" },
    { op: "i32.const", value: bit },
    { op: "i32.and" },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...buildClosureUndefinedTest(local, d.anyValueTypeIdx),
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [{ op: "value.null" }, { op: "local.set", index: local }],
          else: [
            { op: "local.get", index: local },
            { op: "value.to_object" },
            { op: "object.is", type: d.closureRootTypeIdx },
            ...orProxyTest(local, d.proxyTypeIdx),
            { op: "i32.eqz" },
            { op: "if", blockType: { kind: "empty" }, then: descriptorTypeError(d.errors, 2) },
          ],
        },
      ],
      else: [{ op: "value.null" }, { op: "local.set", index: local }],
    },
  ];
}
export function buildOrdinaryDefineAccessorDefinition(d: OrdinaryDescriptorCallBindings): {
  locals: LocalDef[];
  body: NeutralInstr[];
} {
  return {
    locals: [],
    body: [
      ...preflight(d, 4, 822),
      { op: "local.get", index: 4 },
      { op: "i32.trunc_f64_s" },
      { op: "i32.const", value: 768 },
      { op: "i32.and" },
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: descriptorTypeError(d.errors, 1) },
      ...normalizeHalf(d, 2, 256),
      ...normalizeHalf(d, 3, 512),
      ...arrayDefine(d, [...undefinedValue(d), { op: "local.get", index: 2 }, { op: "local.get", index: 3 }], 4),
      ...[0, 1, 2, 3, 4].map((index): PlainInstr => ({ op: "local.get", index })),
      { op: "call", funcIdx: d.accessorIdx },
      { op: "drop" },
    ],
  };
}
export function buildOrdinaryDefineAttributesDefinition(
  d: OrdinaryDescriptorCallBindings,
  defineDataIdx: FuncHandle,
): { locals: LocalDef[]; body: NeutralInstr[] } {
  return {
    locals: [],
    body: [
      ...preflight(d, 2, 54),
      { op: "local.get", index: 0 },
      { op: "local.get", index: 1 },
      ...undefinedValue(d),
      { op: "local.get", index: 2 },
      { op: "call", funcIdx: defineDataIdx },
    ],
  };
}
