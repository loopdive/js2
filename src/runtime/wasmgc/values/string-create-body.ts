// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { ordinaryObjectStorageFields } from "./ordinary-object-storage-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING } from "./ordinary-object-descriptor-common.js";

/** Construction coordinates only; issued backend owners supply their authority. */
export interface StringCreateBindings {
  readonly objectTypeIdx: number;
  readonly stringObjectTypeIdx: number;
  readonly propMapTypeIdx: number;
  /** (#8480) The index of the String carrier's first private slot, [[StringData]]. */
  readonly firstSlot: number;
  readonly anyStringTypeIdx: number;
  readonly insertIdx: number;
  readonly boxNumberIdx: number;
  readonly initialCapacity: number;
  readonly lengthKey: { readonly kind: "global" | "function"; readonly index: number };
  readonly realmState?: { readonly stateTypeIdx: number; readonly realmGlobalIdx: number };
}
function fail(detail: string): never {
  throw Error("StringCreate body: " + detail);
}
function data(input: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!input || typeof input !== "object" || Array.isArray(input)) fail("data bindings required");
  const prototype = Object.getPrototypeOf(input);
  if (prototype !== null && prototype !== Object.prototype) fail("plain data bindings required");
  const fields = Object.getOwnPropertyDescriptors(input);
  if (Reflect.ownKeys(fields).some((key) => typeof key !== "string" || !keys.includes(key))) fail("unknown binding");
  return Object.fromEntries(
    keys.map((key) => {
      const field = Object.hasOwn(fields, key) ? fields[key] : undefined;
      if (!field || !Object.hasOwn(field, "value")) fail("missing/non-data binding " + key);
      return [key, field.value];
    }),
  );
}
function coordinate(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 0xffffffff)
    fail("invalid coordinate");
  return value;
}
export function checkedStringCreateCapacity(value: unknown): number {
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 2 ||
    value > 0x40000000 ||
    (value & (value - 1)) !== 0
  )
    fail("capacity must be a power of two with room after length insertion");
  return value;
}

/**
 * (explicit ordinary-object-or-null prototype, native AnyString payload) -> String object.
 * The immutable private payload is retained. Length is an ordinary nonwritable,
 * nonenumerable, nonconfigurable data property; indexed characters remain virtual.
 */
export function buildStringCreateDefinition(input: StringCreateBindings): { locals: LocalDef[]; body: NeutralInstr[] } {
  const keys = [
    "objectTypeIdx",
    "stringObjectTypeIdx",
    "propMapTypeIdx",
    "firstSlot",
    "anyStringTypeIdx",
    "insertIdx",
    "boxNumberIdx",
    "initialCapacity",
    "lengthKey",
  ] as const;
  const hasState = Object.hasOwn(input, "realmState");
  const raw = data(input, hasState ? [...keys, "realmState"] : keys);
  const typeKeys = ["objectTypeIdx", "stringObjectTypeIdx", "propMapTypeIdx", "anyStringTypeIdx"] as const;
  const types = typeKeys.map((key) => coordinate(raw[key]));
  if (new Set(types).size !== types.length) fail("aliased type coordinates");
  const [objectTypeIdx, stringObjectTypeIdx, propMapTypeIdx, anyStringTypeIdx] = types;
  const insertIdx = coordinate(raw.insertIdx),
    boxNumberIdx = coordinate(raw.boxNumberIdx);
  const firstSlot = coordinate(raw.firstSlot);
  const initialCapacity = checkedStringCreateCapacity(raw.initialCapacity);
  const key = data(raw.lengthKey, ["kind", "index"]),
    keyIndex = coordinate(key.index);
  if (key.kind !== "global" && key.kind !== "function") fail("invalid length-key binding");
  const readKey: NeutralInstr =
    key.kind === "global" ? { op: "global.get", index: keyIndex } : { op: "call", funcIdx: keyIndex };
  const state = hasState ? data(raw.realmState, ["stateTypeIdx", "realmGlobalIdx"]) : undefined;
  const stateType = state ? coordinate(state.stateTypeIdx) : undefined,
    realmGlobal = state ? coordinate(state.realmGlobalIdx) : undefined;
  if (stateType !== undefined && types.includes(stateType)) fail("aliased realm state type");
  // An explicit null must never request an implicit realm prototype.
  const { nullPrototype } = ORDINARY_OBJECT_DESCRIPTOR_ENCODING;
  const nullPrototypeFlag: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "object.is_null" },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [{ op: "i32.const", value: nullPrototype }],
      else: [{ op: "i32.const", value: 0 }],
    },
  ];
  return {
    locals: [{ name: "object", type: { kind: "ref", typeIdx: stringObjectTypeIdx! } }],
    body: [
      // Mixed prototype admission belongs to the stateful caller; own storage stays null-rooted.
      ...(stateType !== undefined
        ? [{ op: "object.null", type: objectTypeIdx! } as NeutralInstr]
        : ([
            { op: "local.get", index: 0 },
            { op: "value.to_object" },
            { op: "object.as", type: objectTypeIdx!, nullable: true },
          ] as NeutralInstr[])),
      ...ordinaryObjectStorageFields(
        propMapTypeIdx!,
        initialCapacity,
        firstSlot,
        stateType === undefined ? nullPrototypeFlag : nullPrototype,
      ),
      { op: "local.get", index: 1 },
      ...(stateType !== undefined
        ? ([
            { op: "local.get", index: 0 },
            { op: "global.get", index: realmGlobal! },
            { op: "object.non_null" },
            { op: "record.new", type: stateType },
          ] as NeutralInstr[])
        : []),
      { op: "record.new", type: stringObjectTypeIdx! },
      { op: "local.set", index: 2 },
      { op: "local.get", index: 2 },
      readKey,
      { op: "value.from_object" },
      { op: "local.get", index: 1 },
      { op: "record.get", type: anyStringTypeIdx!, field: 0 },
      { op: "f64.convert_i32_u" },
      { op: "call", funcIdx: boxNumberIdx },
      { op: "value.to_object" },
      { op: "i32.const", value: 0 }, // length attributes all false
      { op: "i32.const", value: 0 }, // length is the first ordinary own string key
      { op: "call", funcIdx: insertIdx },
      { op: "local.get", index: 2 },
      { op: "i32.const", value: 1 },
      { op: "record.set", type: objectTypeIdx!, field: 5 },
      { op: "local.get", index: 2 },
      { op: "value.from_object" },
    ],
  };
}
