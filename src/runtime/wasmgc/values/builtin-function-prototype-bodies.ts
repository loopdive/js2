// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr, FuncHandle } from "../../../wasm/model/instructions.js";
import {
  builtinUndefined,
  builtinFailure,
  sourceClosureOrdinal,
  type BuiltinFunctionDefinition,
} from "./builtin-function-bodies.js";
import {
  abortIfUnmodelled,
  buildBuiltinFunctionEntryGet,
  findInStorage,
  entryField,
  holdsIdentityOnlyObject,
  type BuiltinFunctionPropertyOperands,
} from "./builtin-function-property-bodies.js";
import { buildExactObjectKeyMatch, buildObjectHintedIndex } from "./object-key-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { BUILTIN_FUNCTION_PROTOTYPE_FIELD, BUILTIN_IDENTITY_ONLY_FLAG } from "./builtin-function-layouts.js";

export interface BuiltinFunctionPrototypeOperands extends BuiltinFunctionPropertyOperands {
  readonly globalForIn?: {
    readonly receiver: number;
    readonly stringType: number;
    readonly declared: readonly Instr[][];
    readonly hidden: readonly Instr[][];
    readonly uncertain: readonly Instr[][];
  };
  readonly getPrototypeOf: FuncHandle;
  readonly lookup: FuncHandle;
  readonly hashedStringType: number;
  readonly stringWrapperType?: number;
  readonly isExtensible: FuncHandle;
}
const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const n = (value: number): Instr => ({ op: "i32.const", value });
const call = (funcIdx: FuncHandle): Instr => ({ op: "call", funcIdx });
const empty = { kind: "empty" } as const;
const object = (d: BuiltinFunctionPrototypeOperands, local: number): Instr[] => [
  get(local),
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: d.objectTypeIdx },
];
/** The [[Prototype]] link of the ordinary object in `cursor`. (#7609) An identity-only object's is unknown. */
const parentLink = (d: BuiltinFunctionPrototypeOperands, cursor: number): Instr[] => [
  ...abortIfUnmodelled(d, object(d, cursor)),
  ...object(d, cursor),
  { op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx: 0 },
  { op: "extern.convert_any" },
];
/** Returns actual parent, or an explicit gap. Null on the incomplete anchor is not public absence. */
export function ordinaryParent(
  d: BuiltinFunctionPrototypeOperands,
  cursor: number,
  next: number,
  gap: Instr[],
): Instr[] {
  return [
    ...parentLink(d, cursor),
    { op: "local.tee", index: next },
    { op: "ref.is_null" },
    {
      op: "if",
      blockType: empty,
      then: [
        get(cursor),
        { op: "global.get", index: d.objectPrototype },
        call(d.sameValue),
        ...object(d, cursor),
        { op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx: 4 },
        n(128),
        { op: "i32.and" },
        { op: "i32.eqz" },
        { op: "i32.or" },
        { op: "if", blockType: empty, then: gap },
      ],
    },
  ];
}
/**
 * Native bounded lookup: 0 absent, 1 present, 2 missing realm parent/population,
 * 3 unknown carrier. The owner admits only an effectively final ordinary type;
 * extensible roots need an authenticated heterogeneous own-property dispatcher.
 */
export function buildBuiltinFunctionLookup(d: BuiltinFunctionPrototypeOperands): BuiltinFunctionDefinition {
  const missing = (status: number): Instr[] => [
    n(status),
    { op: "ref.null", typeIdx: d.entryTypeIdx },
    { op: "return" },
  ];
  return {
    locals: [
      { name: "cursor", type: { kind: "externref" } },
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "next", type: { kind: "externref" } },
    ],
    body: [
      call(d.initializer),
      get(0),
      set(2),
      {
        op: "loop",
        blockType: empty,
        body: [
          get(2),
          { op: "ref.is_null" },
          { op: "if", blockType: empty, then: missing(0) },
          get(2),
          { op: "any.convert_extern" },
          { op: "ref.test", typeIdx: d.objectTypeIdx },
          {
            op: "if",
            blockType: empty,
            then: [
              ...findInStorage(d, 2, 1),
              set(3),
              // Do not follow a parent or report its incompleteness until the own entry misses.
              get(3),
              { op: "ref.is_null" },
              { op: "if", blockType: empty, then: ordinaryParent(d, 2, 4, missing(2)) },
            ],
            else: [
              get(2),
              call(d.match),
              { op: "i32.eqz" },
              { op: "if", blockType: empty, then: missing(3) },
              get(2),
              get(1),
              call(d.findOwn),
              set(3),
              get(2),
              call(d.getPrototypeOf),
              set(4),
            ],
          },
          get(3),
          { op: "ref.is_null" },
          { op: "i32.eqz" },
          { op: "if", blockType: empty, then: [n(1), get(3), { op: "return" }] },
          get(4),
          set(2),
          { op: "br", depth: 0 },
        ],
      },
      { op: "unreachable" },
    ],
  };
}
export function buildBuiltinFunctionGet(d: BuiltinFunctionPrototypeOperands): BuiltinFunctionDefinition {
  const entry = 3,
    key = 6,
    map = 7;
  const miss: Instr = { op: "br_if", depth: 0 };
  const mask: Instr[] = [get(map), { op: "array.len" }, n(1), { op: "i32.sub" }];
  const objectField = (fieldIdx: number): Instr[] => [
    ...object(d, 0),
    { op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx },
  ];
  const ownData: Instr[] = [
    // The full lookup initializes a cold realm and preserves reentrant and failed initialization.
    { op: "global.get", index: d.state },
    n(2),
    { op: "i32.ne" },
    miss,
    get(0),
    { op: "any.convert_extern" },
    { op: "ref.test", typeIdx: d.objectTypeIdx },
    { op: "i32.eqz" },
    miss,
    // These receivers have additional own-property semantics.
    ...(d.stringWrapperType === undefined
      ? []
      : [
          get(0),
          { op: "any.convert_extern" } as Instr,
          { op: "ref.test", typeIdx: d.stringWrapperType } as Instr,
          miss,
        ]),
    ...(holdsIdentityOnlyObject(d)
      ? [...objectField(OBJECT_FIELD.flags), n(BUILTIN_IDENTITY_ONLY_FLAG), { op: "i32.and" } as Instr, miss]
      : []),
    get(1),
    { op: "any.convert_extern" },
    { op: "local.tee", index: key },
    { op: "ref.test", typeIdx: d.hashedStringType },
    { op: "i32.eqz" },
    miss,
    ...objectField(OBJECT_FIELD.props),
    { op: "local.tee", index: map },
    ...buildObjectHintedIndex(d.hashedStringType, key, mask),
    { op: "array.get", typeIdx: d.mapTypeIdx },
    { op: "local.tee", index: entry },
    { op: "ref.is_null" },
    miss,
    ...entryField(d, entry, PROP_ENTRY_FIELD.flags),
    n(flags.accessor | flags.tombstone),
    { op: "i32.and" },
    miss,
    ...buildExactObjectKeyMatch(d.entryTypeIdx, entry, key),
    { op: "i32.eqz" },
    miss,
    n(1),
    ...entryField(d, entry, PROP_ENTRY_FIELD.value),
    { op: "extern.convert_any" },
    { op: "return" },
  ];
  return {
    locals: [
      { name: "entry", type: { kind: "ref_null", typeIdx: d.entryTypeIdx } },
      { name: "getter", type: { kind: "externref" } },
      { name: "status", type: { kind: "i32" } },
      { name: "key", type: { kind: "anyref" } },
      { name: "map", type: { kind: "ref_null", typeIdx: d.mapTypeIdx } },
    ],
    body: [
      { op: "block", blockType: empty, body: ownData },
      get(0),
      get(1),
      call(d.lookup),
      set(3),
      { op: "local.tee", index: 5 },
      n(1),
      { op: "i32.ne" },
      { op: "if", blockType: empty, then: [get(5), ...builtinUndefined(d), { op: "return" }] },
      ...buildBuiltinFunctionEntryGet(d, 3, 2, 4),
    ],
  };
}
export function buildBuiltinFunctionHas(d: BuiltinFunctionPrototypeOperands): BuiltinFunctionDefinition {
  const global = d.globalForIn;
  const ordinary: Instr[] = [get(0), get(1), call(d.lookup), { op: "drop" }];
  if (!global) return { locals: [], body: ordinary };
  const matchKey = (name: Instr[]): Instr[] => [get(1), ...structuredClone(name), call(d.sameValue)];
  const sealed: Instr[] = [
    // The for-in enumerator issues only string keys. Unknown symbol or optional embedding presence stays opaque.
    get(1),
    { op: "any.convert_extern" },
    { op: "ref.test", typeIdx: global.stringType },
    { op: "i32.eqz" },
    { op: "if", blockType: empty, then: [{ op: "unreachable" }] },
    ...global.declared.flatMap((name): Instr[] => [
      ...matchKey(name),
      { op: "if", blockType: empty, then: [n(1), { op: "return" }] },
    ]),
    ...[...global.hidden, ...global.uncertain].flatMap((name): Instr[] => [
      ...matchKey(name),
      { op: "if", blockType: empty, then: [{ op: "unreachable" }] },
    ]),
    // Inherited additions can disappear in the loop body. The kernel rechecks the live prototype without invoking a getter.
    { op: "global.get", index: d.objectPrototype },
    get(1),
    call(d.lookup),
    { op: "drop" },
    { op: "return" },
  ];
  return {
    locals: [],
    body: [
      get(0),
      { op: "global.get", index: global.receiver },
      call(d.sameValue),
      { op: "if", blockType: empty, then: sealed },
      ...ordinary,
    ],
  };
}

/** Prove a miss over ordinary objects, ending at explicit null or the catalogued Object.prototype.
 * The existing lookup checks live entries first without invoking an accessor. A miss can cross only plain ordinary
 * objects: other realm prototypes may omit members and functions have separate storage and prototype rules.
 */
export function buildComputedPropertyKnown(
  d: BuiltinFunctionPrototypeOperands,
  has: FuncHandle,
  rootKeys: readonly Instr[][],
): BuiltinFunctionDefinition {
  const [cursor, next, status] = [2, 3, 4];
  const answer = (value: number): Instr[] => [n(value), { op: "return" }];
  const when = (test: Instr[], then: Instr[]): Instr[] => [...test, { op: "if", blockType: empty, then }];
  const sameObject = (index: number): Instr[] => [get(cursor), { op: "global.get", index }, call(d.sameValue)];
  return {
    locals: [
      { name: "cursor", type: { kind: "externref" } },
      { name: "next", type: { kind: "externref" } },
      { name: "status", type: { kind: "i32" } },
    ],
    body: [
      get(0),
      get(1),
      call(has),
      set(status),
      ...when([get(status), n(1), { op: "i32.eq" }], answer(1)),
      ...when([get(status), n(2), { op: "i32.gt_u" }], [{ op: "unreachable" }]),
      // A new name on this shared ancestor can hide an omitted member on a nearer native prototype.
      ...when([get(0), { op: "global.get", index: d.objectPrototype }, call(d.sameValue)], answer(0)),
      get(0),
      set(cursor),
      {
        op: "loop",
        blockType: empty,
        body: [
          ...when([get(cursor), { op: "ref.is_null" }], answer(1)),
          ...when(sameObject(d.objectPrototype), [
            ...rootKeys.flatMap((key) => when([get(1), ...key, call(d.sameValue)], answer(0))),
            ...answer(1),
          ]),
          ...d.objects.flatMap(({ global }) => when(sameObject(global), answer(0))),
          ...when([get(cursor), call(d.match)], answer(0)),
          ...ordinaryParent(d, cursor, next, answer(0)),
          get(next),
          set(cursor),
          { op: "br", depth: 0 },
        ],
      },
      { op: "unreachable" },
    ],
  };
}
/**
 * One [[GetPrototypeOf]] step of a heterogeneous walk into `next`: a function object's link, or an ordinary object's
 * actual link. `unknown` runs for a carrier that is neither; `unresolved` for an ordinary object whose null link is the
 * storage's implicit parent rather than a known null. `next` differs from `cursor`: that check reads the cursor after
 * the link is stored.
 */
export function buildBuiltinFunctionParentStep(
  d: BuiltinFunctionPrototypeOperands,
  cursor: number,
  next: number,
  unknown: readonly Instr[],
  unresolved: readonly Instr[],
): Instr[] {
  return [
    get(cursor),
    call(d.match),
    {
      op: "if",
      blockType: empty,
      then: [get(cursor), call(d.getPrototypeOf), set(next)],
      else: [
        get(cursor),
        { op: "any.convert_extern" },
        { op: "ref.test", typeIdx: d.objectTypeIdx },
        { op: "i32.eqz" },
        { op: "if", blockType: empty, then: structuredClone([...unknown]) },
        // Prototype population is irrelevant to the walk; the actual Object.prototype null link is known, while an
        // implicit parent is unresolved.
        ...parentLink(d, cursor),
        { op: "local.tee", index: next },
        { op: "ref.is_null" },
        {
          op: "if",
          blockType: empty,
          then: [
            ...object(d, cursor),
            { op: "struct.get", typeIdx: d.objectTypeIdx, fieldIdx: 4 },
            n(128),
            { op: "i32.and" },
            { op: "i32.eqz" },
            { op: "if", blockType: empty, then: structuredClone([...unresolved]) },
          ],
        },
      ],
    },
  ];
}
/**
 * Bounded SetPrototypeOf on owned builtin targets. An unresolved or unknown walk
 * returns 2/3 before mutation. Ordinary objects cannot acquire function links here.
 */
export function buildBuiltinFunctionSetPrototype(d: BuiltinFunctionPrototypeOperands): BuiltinFunctionDefinition {
  return {
    locals: [
      { name: "cursor", type: { kind: "externref" } },
      { name: "next", type: { kind: "externref" } },
      { name: "targetOrdinal", type: { kind: "i32" } },
    ],
    body: [
      get(0),
      call(d.match),
      { op: "local.tee", index: 4 },
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: builtinFailure(d) },
      // (#7354 C) A source closure's [[Prototype]] is fixed until a slice needs it mutable (ES5 has no way to ask).
      get(4),
      n(sourceClosureOrdinal(d)),
      { op: "i32.eq" },
      { op: "if", blockType: empty, then: [n(3), { op: "return" }] },
      get(0),
      call(d.getPrototypeOf),
      get(1),
      call(d.sameValue),
      { op: "if", blockType: empty, then: [n(1), { op: "return" }] },
      get(0),
      call(d.isExtensible),
      { op: "i32.eqz" },
      { op: "if", blockType: empty, then: [n(0), { op: "return" }] },
      get(1),
      set(2),
      {
        op: "block",
        blockType: empty,
        body: [
          {
            op: "loop",
            blockType: empty,
            body: [
              get(2),
              { op: "ref.is_null" },
              { op: "br_if", depth: 1 },
              get(2),
              get(0),
              call(d.sameValue),
              { op: "if", blockType: empty, then: [n(0), { op: "return" }] },
              ...buildBuiltinFunctionParentStep(d, 2, 3, [n(3), { op: "return" }], [n(2), { op: "return" }]),
              get(3),
              set(2),
              { op: "br", depth: 0 },
            ],
          },
        ],
      },
      ...d.entries.flatMap((entry, ordinal): Instr[] => [
        get(4),
        n(ordinal + 1),
        { op: "i32.eq" },
        {
          op: "if",
          blockType: empty,
          then: [
            get(0),
            { op: "any.convert_extern" },
            { op: "ref.cast", typeIdx: entry.typeIdx },
            get(1),
            { op: "struct.set", typeIdx: entry.typeIdx, fieldIdx: BUILTIN_FUNCTION_PROTOTYPE_FIELD },
            n(1),
            { op: "return" },
          ],
        },
      ]),
      { op: "unreachable" },
    ],
  };
}
