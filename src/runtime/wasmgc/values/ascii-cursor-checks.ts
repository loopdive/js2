// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7754) What a scan over a receiver's input string proves before it reads ahead of the source: the receiver's own
// data entries, its closed source methods and the original String methods.

import type { FuncHandle } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import { BUILTIN_GUARDED_FLAG } from "./builtin-function-layouts.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { CLOSURE_BAG_FIELD_IDX } from "./closure-layouts.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
  objectAs,
  objectIs,
  recordGet,
} from "./emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "./ordinary-object-descriptor-common.js";
import type { NativeStringLayout } from "./string-layouts.js";

export interface CursorOperands {
  readonly kernel: BuiltinFunctionPrototypeOperands;
  readonly strings: NativeStringLayout;
  readonly stringPrototype: number;
  readonly guardedStringMethods: boolean;
  readonly charCodeAt: FuncHandle;
  readonly charCodeAtKey: readonly NeutralInstr[];
  readonly flatten: FuncHandle;
}
export const call = (funcIdx: FuncHandle): PlainInstr => ({ op: "call", funcIdx });
export const miss = (depth = 0): PlainInstr => ({ op: "br_if", depth });
export const empty = { kind: "empty" } as const;
export const i32 = { kind: "i32" } as const;
/** The locals the checks write. `originalMethods` exists when the realm seeds the String methods it guards. */
export interface CheckSlots {
  readonly raw: number;
  readonly receiver: number;
  readonly parent: number;
  readonly property: number;
  readonly originalMethods: number | undefined;
}

export function verifyStringMethod(
  d: CursorOperands,
  property: number,
  checkDescriptor: (local: number, depth: number) => NeutralInstr[],
  key: readonly NeutralInstr[],
  getter: FuncHandle,
  depth = 0,
): NeutralInstr[] {
  const { objectTypeIdx: obj, entryTypeIdx: entry } = d.kernel;
  return [
    { op: "global.get", index: d.stringPrototype },
    { op: "value.to_object" },
    objectAs(obj),
    ...structuredClone(key),
    call(d.kernel.findOrdinary),
    set(property),
    ...checkDescriptor(property, depth),
    get(property),
    recordGet(entry, PROP_ENTRY_FIELD.value),
    { op: "value.from_object" },
    call(getter),
    call(d.kernel.sameValue),
    { op: "i32.eqz" },
    miss(depth),
  ];
}

/** The checks of an object and its own data entries. A failed one branches `depth` blocks out. */
export function cursorChecks({ kernel: k }: CursorOperands, { raw, property }: CheckSlots) {
  const { objectTypeIdx: obj, entryTypeIdx: entry } = k;
  const find = (base: number, key: number): NeutralInstr[] => [
    get(base),
    { op: "object.non_null" },
    get(key),
    call(k.findOrdinary),
  ];
  const checkDescriptor = (local: number, depth = 0, writable = false): NeutralInstr[] => [
    get(local),
    { op: "object.is_null" },
    miss(depth),
    ...maskOwnDataEntryFlags(entry, local, writable),
    n(writable ? flags.writable : 0),
    { op: "i32.ne" },
    miss(depth),
  ];
  const checkedEntry = (base: number, key: number, to: number, writable = false, depth = 0): NeutralInstr[] => [
    ...find(base, key),
    set(to),
    ...checkDescriptor(to, depth, writable),
  ];
  return {
    find,
    checkDescriptor,
    checkedEntry,
    readData: (base: number, key: number, depth = 0): NeutralInstr[] => [
      ...checkedEntry(base, key, property, false, depth),
      get(property),
      recordGet(entry, PROP_ENTRY_FIELD.value),
    ],
    /** The object on the stack in `local`, with no flag at all. */
    ordinaryOperand: (local: number, depth = 0): NeutralInstr[] => [
      tee(raw),
      objectIs(obj),
      { op: "i32.eqz" },
      miss(depth),
      get(raw),
      objectAs(obj),
      tee(local),
      recordGet(obj, OBJECT_FIELD.flags),
      miss(depth),
    ],
  };
}
export type CursorChecks = ReturnType<typeof cursorChecks>;

/** Whether %String.prototype% still has its original methods and parent. The method subset is seeded by the linked
 * realm. The guard covers own writes, and the parent check covers a changed prototype link. */
export function originalStringPrototype({ kernel: k, stringPrototype }: CursorOperands): NeutralInstr[] {
  const obj = k.objectTypeIdx;
  const prototype: NeutralInstr[] = [
    { op: "global.get", index: stringPrototype },
    { op: "value.to_object" },
    objectAs(obj),
  ];
  return [
    ...prototype,
    recordGet(obj, OBJECT_FIELD.flags),
    n(BUILTIN_GUARDED_FLAG),
    { op: "i32.and" },
    { op: "i32.eqz" },
    { op: "i32.eqz" },
    ...prototype,
    recordGet(obj, OBJECT_FIELD.proto),
    { op: "global.get", index: k.objectPrototype },
    { op: "value.to_object" },
    objectAs(obj),
    { op: "object.same" },
    { op: "i32.and" },
  ];
}

/** `originalStringPrototype` in `result`, false before the realm is initialized. */
export function originalStringMethods(d: CursorOperands, result: number): NeutralInstr[] {
  return [
    { op: "global.get", index: d.kernel.state },
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "val", type: i32 }, then: originalStringPrototype(d), else: [n(0)] },
    set(result),
  ];
}

/** The String method `key` is still the one `getter` answers. The realm's own proof saves the lookup. */
export function checkStringMethod(
  d: CursorOperands,
  { property, originalMethods }: CheckSlots,
  { checkDescriptor }: CursorChecks,
  key: readonly NeutralInstr[],
  getter: FuncHandle,
): NeutralInstr[] {
  if (originalMethods === undefined) return verifyStringMethod(d, property, checkDescriptor, key, getter);
  return [
    {
      op: "block",
      blockType: empty,
      body: [get(originalMethods), miss(), ...verifyStringMethod(d, property, checkDescriptor, key, getter, 1)],
    },
  ];
}

/** The method `key` of the receiver, or of its direct prototype, is the closed source function `source`. */
export function checkSourceMethod(
  k: BuiltinFunctionPrototypeOperands,
  { raw, receiver, parent, property }: CheckSlots,
  { find, checkDescriptor }: CursorChecks,
  methodBag: number,
  key: number,
  source: number,
  depth = 0,
): NeutralInstr[] {
  return [
    ...find(receiver, key),
    tee(property),
    { op: "object.is_null" },
    {
      op: "if",
      blockType: empty,
      then: [
        get(parent),
        { op: "object.is_null" },
        miss(depth + 1),
        get(parent),
        recordGet(k.objectTypeIdx, OBJECT_FIELD.flags),
        miss(depth + 1),
        ...find(parent, key),
        set(property),
      ],
    },
    ...checkDescriptor(property, depth),
    get(property),
    recordGet(k.entryTypeIdx, PROP_ENTRY_FIELD.value),
    tee(raw),
    objectIs(k.rootTypeIdx),
    { op: "i32.eqz" },
    miss(depth),
    get(raw),
    objectAs(k.rootTypeIdx),
    recordGet(k.rootTypeIdx, CLOSURE_BAG_FIELD_IDX),
    { op: "value.to_object" },
    tee(raw),
    objectIs(methodBag),
    { op: "i32.eqz" },
    miss(depth),
    get(raw),
    objectAs(methodBag),
    recordGet(methodBag, k.firstSlot),
    get(source),
    call(k.sameValue),
    { op: "i32.eqz" },
    miss(depth),
  ];
}

/** How the program represents `false` and `undefined`, and its ToBoolean for every other value. */
interface ToBooleanOperands {
  readonly toBoolean: FuncHandle;
  readonly boxedBoolean: number;
  readonly falseGlobal?: number;
  readonly undefinedGlobal: number;
}

/** The own data property `key` of `base` is falsy. Only the checked data payload is inspected. Every other
 * representation uses ToBoolean on that same value; descriptor misses still resume in JS. */
export function checkFalsy(
  { boxedBoolean, falseGlobal, undefinedGlobal, toBoolean }: ToBooleanOperands,
  raw: number,
  { readData }: CursorChecks,
  base: number,
  key: number,
): NeutralInstr[] {
  const same = (index: number): NeutralInstr[] => [
    get(raw),
    { op: "object.as", type: COMPARABLE_OBJECT, nullable: true },
    { op: "global.get", index },
    { op: "object.same" },
    miss(1),
  ];
  const booleanPayload: NeutralInstr[] =
    falseGlobal !== undefined
      ? []
      : [
          get(raw),
          objectIs(boxedBoolean),
          {
            op: "if",
            blockType: empty,
            then: [get(raw), objectAs(boxedBoolean), recordGet(boxedBoolean, 0), miss(2), { op: "br", depth: 1 }],
          },
        ];
  return [
    ...readData(base, key),
    set(raw),
    {
      op: "block",
      blockType: empty,
      body: [
        ...booleanPayload,
        get(raw),
        // Identity comparisons accept null. Keeping the guard and both
        // casts nullable lets a closed eqref program erase all three.
        // Foreign carriers still go through their original ToBoolean.
        { op: "object.is", type: COMPARABLE_OBJECT, nullable: true },
        {
          op: "if",
          blockType: empty,
          then: [...(falseGlobal === undefined ? [] : same(falseGlobal)), ...same(undefinedGlobal)],
        },
        get(raw),
        { op: "value.from_object" },
        call(toBoolean),
        miss(1),
      ],
    },
  ];
}
