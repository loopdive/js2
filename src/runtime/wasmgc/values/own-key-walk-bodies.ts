// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7377) The realm's one walk over an object's own keys, and the for-in key snapshot built on it. ObjectDefineProperties
 * (`object-static-bodies.ts`) and EnumerateObjectProperties both read every own key with its enumerable attribute in
 * the kernel's [[OwnPropertyKeys]] order; neither re-derives the order or the attribute. (#7710) The own-key lists
 * (`realm-array-bodies.ts`) walk it too, reading the attribute only for EnumerableOwnProperties.
 */
import type { FuncHandle, LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  argumentVectorEach,
  argumentVectorElement,
  argumentVectorLength,
  type ArgumentVectorTypes,
} from "./argument-vector-bodies.js";
import { ordinaryParent, type BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { plainForInKeys } from "./plain-for-in-keys.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";
import { abortUnmodelledRow } from "./builtin-function-property-bodies.js";
import {
  eachEnumerableGlobalKey,
  eachRealmGlobalKey,
  mayHaveUnstoredKey,
  TABLE_WALK_LOCALS,
  tableWalkFrom,
  type GlobalObjectOperands,
  type TableWalkLocals,
} from "./global-key-bodies.js";
import { isHeldObject } from "./emit-idioms.js";

/** The kernel's own-key list and own-property read, and the vector its list is. */
export interface OwnKeyWalkOperands extends ArgumentVectorTypes {
  readonly ownKeys: FuncHandle;
  readonly ownDescriptor: FuncHandle;
}

/**
 * The locals a walk writes: the key list, the position in it, the key, and, where the caller names one, the key's
 * attribute word (a walk without `word` reads no descriptor).
 */
export interface OwnKeyWalkLocals {
  readonly keys: number;
  readonly index: number;
  readonly key: number;
  readonly word?: number;
}

/**
 * `body` for every own key of the object `object` leaves, in [[OwnPropertyKeys]] order (the kernel's `ownKeys`: array
 * indices ascending, then strings in insertion order, then Symbols), with the key in `key` and its attribute word in
 * `word` (`ownDescriptor`'s; 0 for a key `body` removed meanwhile, which is not enumerable). Symbols are walked too:
 * a caller that wants string keys skips the others. (#8045) `list` replaces the kernel's list of them.
 */
export function eachOwnKey(
  d: OwnKeyWalkOperands,
  object: readonly NeutralInstr[],
  locals: OwnKeyWalkLocals,
  body: readonly NeutralInstr[],
  list: readonly NeutralInstr[] = [...object, { op: "call", funcIdx: d.ownKeys }],
): NeutralInstr[] {
  return [
    ...list,
    { op: "local.set", index: locals.keys },
    ...argumentVectorEach(d, [{ op: "local.get", index: locals.keys }], locals.index, 1, [
      ...keyAtIndex(d, object, locals),
      ...body,
    ]),
  ];
}

/**
 * Stores the listed key at the walk's position and, where the walk names a `word`, its attribute word. `check` runs
 * between the two.
 */
function keyAtIndex(
  d: OwnKeyWalkOperands,
  object: readonly NeutralInstr[],
  { keys, index, key, word }: OwnKeyWalkLocals,
  check: readonly NeutralInstr[] = [],
): NeutralInstr[] {
  const attribute: NeutralInstr[] =
    word === undefined
      ? []
      : [
          ...object,
          { op: "local.get", index: key },
          { op: "call", funcIdx: d.ownDescriptor },
          { op: "drop" },
          { op: "drop" },
          { op: "drop" },
          { op: "local.set", index: word },
          { op: "drop" },
        ];
  return [
    ...argumentVectorElement(d, [{ op: "local.get", index: keys }], [{ op: "local.get", index }]),
    { op: "local.set", index: key },
    ...check,
    ...attribute,
  ];
}

/** (#7739) A held receiver whose own keys the realm does not hold all of, with its catalog row's named abort. */
export interface PartialOwnKeyReceiver {
  readonly receiver: readonly NeutralInstr[];
  readonly abort: FuncHandle;
}

/** (#9787) A held receiver whose names are all known, with those the realm does not store. */
export interface NamedOwnKeyReceiver {
  readonly receiver: readonly NeutralInstr[];
  readonly unstored: readonly NeutralInstr[][];
}

/**
 * The refusal before a walk that must see every own key: the named abort where the object `object` leaves is one of
 * `receivers`.
 */
export function abortAtPartialReceivers(
  receivers: readonly PartialOwnKeyReceiver[],
  object: readonly NeutralInstr[],
): NeutralInstr[] {
  return receivers.flatMap(({ receiver, abort }): NeutralInstr[] => [
    ...isHeldObject(object, receiver),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "call", funcIdx: abort }, { op: "unreachable" }],
    },
  ]);
}

/** What the for-in snapshot reads beyond the walk: the kernel's carriers, chain and SameValue, and the string type. */
export interface ForInKeysOperands extends BuiltinFunctionPrototypeOperands, OwnKeyWalkOperands {
  readonly anyStrTypeIdx: number;
}

/**
 * `js.object.for-in-keys(object) -> list`: EnumerateObjectProperties (§14.7.5.9) as a snapshot, the argument vector of
 * the string keys a for-in visits. `undefined` and `null` give the empty list (§14.7.5.6 step 6.b). An ordinary or a
 * function object of this realm (the carriers the kernel's `ownKeys` serves) is walked from itself along its
 * [[Prototype]] links to the end of the chain: each object's string keys in own-key order, a key already seen on the
 * way (enumerable or not) skipped, an enumerable one listed. (#9124) An object lists a key once, so only the keys of the
 * objects before it are compared: none for the walked object itself. Symbols are never listed. Keys added after the snapshot are
 * not visited, which the specification allows.
 *
 * Every other value aborts at run time (`unreachable`): a primitive needs ToObject and its wrapper's keys (a string's
 * indices), and an unknown carrier is no object the kernel can walk. So does a link that ends at an object whose
 * prototype the kernel has not settled (`ordinaryParent`'s gap) anywhere but at the realm's Object.prototype, whose
 * own properties are user additions only: the specification's are all non-enumerable, and nothing lies beyond it.
 *
 * (#8045) The global object, as the walked object itself, lists the keys the program declares, then walks the keys it
 * stores (a created or eval-instantiated property among them) ({@link globalLevel}). (#8150) A partially materialized
 * prototype, anywhere on the chain, hides the keys it does not store ({@link shapeLevel}).
 *
 * (#9332) An ordinary object that inherits nothing enumerable, the usual receiver, is answered first and without the
 * walk ({@link plainForInKeys}).
 */
export function buildForInKeysDefinition(d: ForInKeysOperands): SourceObjectDefinition {
  const [result, seen, cursor, next, keys, index, key, word, probe, hidden, seenBefore, walksGlobal] = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12,
  ];
  const get = (local: number): PlainInstr => ({ op: "local.get", index: local });
  const set = (local: number): PlainInstr => ({ op: "local.set", index: local });
  const push = (list: number): NeutralInstr[] => [get(list), get(key), { op: "call", funcIdx: d.push }];
  const isSeen: NeutralInstr[] = [
    { op: "i32.const", value: 0 },
    set(hidden),
    ...argumentVectorEach(
      d,
      [get(seen)],
      probe,
      1,
      [
        ...argumentVectorElement(d, [get(seen)], [get(probe)]),
        get(key),
        { op: "call", funcIdx: d.sameValue },
        { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 1 }, set(hidden)] },
      ],
      [get(seenBefore)],
    ),
    ...(d.globalObject
      ? [
          get(walksGlobal),
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [...mayHaveUnstoredKey(d.globalObject, key), get(hidden), { op: "i32.or" }, set(hidden)],
          } satisfies NeutralInstr,
        ]
      : []),
    get(hidden),
  ];
  const objectList = shapeLevel(d, { cursor, key }, () => push(seen), [
    get(cursor),
    { op: "call", funcIdx: d.ownKeys },
  ]);
  // Behind the list: making it marks the keys the object does not store as seen.
  const levelKeys: NeutralInstr[] = [...objectList, ...argumentVectorLength(d, [get(seen)]), set(seenBefore)];
  // A string key not seen on the way: it hides any later one of its name, and is listed when enumerable.
  const visit = (): NeutralInstr[] => [
    get(key),
    { op: "value.to_object" },
    { op: "object.is", type: d.anyStrTypeIdx },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...isSeen,
        { op: "i32.eqz" },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...push(seen),
            get(word),
            { op: "i32.const", value: flags.enumerable },
            { op: "i32.and" },
            { op: "if", blockType: { kind: "empty" }, then: push(result) },
          ],
        },
      ],
    },
  ];
  // A function's [[Prototype]] is the kernel's; an ordinary object's is its link.
  const link: NeutralInstr[] = [
    get(cursor),
    { op: "call", funcIdx: d.match },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [get(cursor), { op: "call", funcIdx: d.getPrototypeOf }, set(next)],
      else: ordinaryParent(d, cursor, next, [
        get(cursor),
        { op: "global.get", index: d.objectPrototype },
        { op: "call", funcIdx: d.sameValue },
        { op: "i32.eqz" },
        { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
      ]),
    },
  ];
  const empty: NeutralInstr[] = [get(result), { op: "return" }];
  const locals: LocalDef[] = [
    ...["result", "seen", "cursor", "next", "keys"].map((name) => ({ name, type: { kind: "externref" } as const })),
    { name: "index", type: { kind: "i32" } },
    { name: "key", type: { kind: "externref" } },
    ...["word", "probe", "hidden", "seenBefore", ...(d.globalObject ? ["walksGlobal"] : [])].map((name) => ({
      name,
      type: { kind: "i32" } as const,
    })),
    ...(d.globalObject ? TABLE_WALK_LOCALS : []),
  ];
  const plain = plainForInKeys(d, locals.length + 1);
  return {
    locals: [...locals, ...plain.locals],
    body: [
      ...plain.body,
      { op: "call", funcIdx: d.initializer },
      { op: "call", funcIdx: d.newVector },
      set(result),
      get(0),
      { op: "object.is_null" },
      { op: "if", blockType: { kind: "empty" }, then: empty },
      get(0),
      { op: "global.get", index: d.undefinedGlobal },
      { op: "value.from_object" },
      { op: "call", funcIdx: d.sameValue },
      { op: "if", blockType: { kind: "empty" }, then: empty },
      // (#7354 O2b convention) Run-time abort, never a wrong answer: a primitive or an unknown carrier is no object
      // the kernel walks.
      get(0),
      { op: "call", funcIdx: d.match },
      get(0),
      { op: "value.to_object" },
      { op: "object.is", type: d.objectTypeIdx },
      { op: "i32.or" },
      { op: "i32.eqz" },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
      { op: "call", funcIdx: d.newVector },
      set(seen),
      get(0),
      set(cursor),
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [
          ...globalLevel(
            d,
            { cursor, walksGlobal, walk: tableWalkFrom(walksGlobal + 1), keys, index, key, word },
            // The key table hides a key it names from the rest of the walk.
            (named) => (named ? push(result) : visit()),
            eachOwnKey(d, [get(cursor)], { keys, index, key, word }, visit(), levelKeys),
          ),
          ...link,
          get(next),
          { op: "object.is_null" },
          { op: "if", blockType: { kind: "empty" }, then: empty },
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
 * (#8150) The own-key list of the object at `cursor` where it is a partially materialized prototype (a
 * `partialObjectShapes` row not seeded whole), else `otherwise`. Its hidden keys are built-in properties the realm does
 * not store, each non-enumerable (§18: a built-in's properties are, unless specified otherwise), so the walk marks
 * them seen (each hides a later key of its name) and lists the keys it stores.
 */
function shapeLevel(
  d: ForInKeysOperands,
  { cursor, key }: { readonly cursor: number; readonly key: number },
  markSeen: () => NeutralInstr[],
  otherwise: readonly NeutralInstr[],
): NeutralInstr[] {
  return d.partialObjectShapes.reduceRight<NeutralInstr[]>(
    (rest, { singleton, hiddenKeys, whole }) =>
      whole || singleton === d.globalObject?.object
        ? rest
        : [
            { op: "local.get", index: cursor },
            { op: "global.get", index: singleton },
            { op: "call", funcIdx: d.sameValue },
            {
              op: "if",
              blockType: { kind: "val", type: { kind: "externref" } },
              then: [
                ...hiddenKeys.flatMap((hidden): NeutralInstr[] => [
                  ...structuredClone(hidden),
                  { op: "local.set", index: key },
                  ...markSeen(),
                ]),
                { op: "local.get", index: cursor },
                { op: "call", funcIdx: d.storedOwnKeys! },
              ],
              else: rest,
            },
          ],
    [...otherwise],
  );
}

/** What the walks over the global object's keys read. */
export type GlobalObjectNameOperands = Pick<
  ForInKeysOperands,
  "arrayIndex" | "storedOwnKeys" | "globalObject" | "unmodelled" | "objectTypeIdx" | "entryTypeIdx" | "findOrdinary"
>;

/** Leaves the keys that the object `object` leaves stores; aborts for an array index, which precedes every name. */
function storedKeysAfterNames(
  d: ArgumentVectorTypes & Pick<ForInKeysOperands, "arrayIndex" | "storedOwnKeys">,
  object: readonly NeutralInstr[],
  keys: number,
): NeutralInstr[] {
  const list: PlainInstr = { op: "local.get", index: keys };
  return [
    ...object,
    { op: "call", funcIdx: d.storedOwnKeys! },
    { op: "local.tee", index: keys },
    ...argumentVectorLength(d, []),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...argumentVectorElement(d, [list], [{ op: "i32.const", value: 0 }]),
        { op: "call", funcIdx: d.arrayIndex },
        { op: "i64.const", value: 0n },
        { op: "i64.ge_s" },
        { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
      ],
    },
    list,
  ];
}

/**
 * (#9787) Leaves the own keys of the object `object` leaves for a walk of its names. Of one of `receivers`, those are the
 * stored keys, after `body` for each name the realm leaves out: no program changed such a property, since every access of
 * it stops. The order of the properties a realm starts with is its own choice, so these may come first; an array index
 * precedes them all.
 */
export function namesBesideUnstored(
  d: OwnKeyWalkOperands & Pick<ForInKeysOperands, "arrayIndex" | "storedOwnKeys">,
  receivers: readonly NamedOwnKeyReceiver[],
  object: readonly NeutralInstr[],
  { keys, key }: Pick<OwnKeyWalkLocals, "keys" | "key">,
  body: () => readonly NeutralInstr[],
): NeutralInstr[] {
  const listed: NeutralInstr[] = [...object, { op: "call", funcIdx: d.ownKeys }];
  return receivers.reduceRight<NeutralInstr[]>(
    (otherwise, { receiver, unstored }) => [
      ...isHeldObject(object, receiver),
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "externref" } },
        then: [
          ...unstored.flatMap((name) => [...name, { op: "local.set", index: key } as const, ...body()]),
          ...storedKeysAfterNames(d, object, keys),
        ],
        else: otherwise,
      },
    ],
    listed,
  );
}

/** The locals of a walk over the global object's keys: the stored keys' and the key table's. */
export type GlobalObjectKeyLocals = OwnKeyWalkLocals & { readonly walk: TableWalkLocals };

/**
 * (#9011) `body` for every own key of the global object, which `object` leaves, as `eachOwnKey` runs it, in creation
 * order: the realm's globals (those its storage lacks, then (#9603) those it is made with), then what the program
 * declares, then what the storage holds beside them. (#9394) A walk that reads the attributes skips the globals the
 * storage lacks, which are not enumerable. `named`: the key table names the key, so it is a string, and enumerable in such
 * a walk.
 */
export function eachGlobalObjectKey(
  d: OwnKeyWalkOperands & GlobalObjectNameOperands & { readonly globalObject: GlobalObjectOperands },
  object: readonly NeutralInstr[],
  { walk, ...locals }: GlobalObjectKeyLocals,
  body: (named: boolean) => NeutralInstr[],
): NeutralInstr[] {
  const { keys, index, key, word } = locals;
  const get = (local: number): PlainInstr => ({ op: "local.get", index: local });
  const undetermined = (): NeutralInstr[] => abortUnmodelledRow(d, [...object, { op: "value.to_object" }]);
  const named = (name: NeutralInstr[]): NeutralInstr[] => [...name, { op: "local.set", index: key }, ...body(true)];
  // A stored key that the table names too is the declaration's.
  const visit = (): NeutralInstr[] => [
    ...mayHaveUnstoredKey(d.globalObject, key),
    { op: "i32.eqz" },
    { op: "if", blockType: { kind: "empty" }, then: body(false) },
  ];
  // The list is in creation order, so the keys the realm is made with are its first ones: the walk stops at another.
  const endOfSeeded: NeutralInstr[] = [
    ...object,
    { op: "value.to_object" },
    { op: "object.as", type: d.objectTypeIdx },
    get(key),
    { op: "call", funcIdx: d.findOrdinary },
    { op: "object.non_null" },
    { op: "record.get", type: d.entryTypeIdx, field: PROP_ENTRY_FIELD.seq },
    { op: "i32.const", value: d.globalObject.seeded },
    { op: "i32.ge_u" },
    { op: "br_if", depth: 1 },
  ];
  const eachStored = (check: readonly NeutralInstr[], start?: readonly NeutralInstr[]): NeutralInstr[] => {
    const next = [...keyAtIndex(d, object, locals, check), ...visit()];
    return argumentVectorEach(d, [get(keys)], index, 1, next, undefined, start);
  };
  const enumerable: NeutralInstr[] =
    word === undefined
      ? []
      : [
          { op: "i32.const", value: flags.enumerable },
          { op: "local.set", index: word },
        ];
  return [
    ...(word === undefined ? eachRealmGlobalKey(d, walk, undetermined(), named) : []),
    ...storedKeysAfterNames(d, object, keys),
    { op: "local.set", index: keys },
    ...eachStored(endOfSeeded),
    ...enumerable,
    ...eachEnumerableGlobalKey(d, walk, undetermined(), named),
    ...eachStored([], [get(index)]),
  ];
}

/** The locals {@link describedKeys} writes beyond the walk's: the table walk's, then the list. */
export const DESCRIBED_KEYS_LOCALS: readonly LocalDef[] = [
  ...TABLE_WALK_LOCALS,
  { name: "listed", type: { kind: "externref" } },
];

/**
 * (#9369) The own keys of the object `object` leaves, as a list for a caller that tests each key's attributes when it
 * comes to it. The list of the global object leaves out the realm's globals, whose attributes the storage may lack.
 * `first`: the first of the {@link DESCRIBED_KEYS_LOCALS}.
 */
export function describedKeys(
  d: OwnKeyWalkOperands & GlobalObjectNameOperands & Pick<ForInKeysOperands, "newVector" | "push">,
  object: readonly NeutralInstr[],
  locals: Required<OwnKeyWalkLocals>,
  first: number,
): NeutralInstr[] {
  const ownKeys: NeutralInstr[] = [...object, { op: "call", funcIdx: d.ownKeys }];
  const { globalObject } = d;
  if (!globalObject) return ownKeys;
  const list: PlainInstr = { op: "local.get", index: first + TABLE_WALK_LOCALS.length };
  const append = (): NeutralInstr[] => [list, { op: "local.get", index: locals.key }, { op: "call", funcIdx: d.push }];
  return [
    ...isHeldObject(object, [{ op: "global.get", index: globalObject.object }]),
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "externref" } },
      then: [
        { op: "call", funcIdx: d.newVector },
        { op: "local.set", index: list.index },
        ...eachGlobalObjectKey({ ...d, globalObject }, object, { walk: tableWalkFrom(first), ...locals }, append),
        list,
      ],
      else: ownKeys,
    },
  ];
}

/**
 * (#8045) A for-in's walk of the object at `cursor`: `body` for each key of the global object
 * ({@link eachGlobalObjectKey}), else `otherwise`. `walksGlobal` then hides its keys and the realm's unstored globals
 * from the rest of the walk. It aborts for a global object reached as a prototype: only a
 * walk of the other objects' keys says how many keys it has seen before (`seenBefore`).
 */
function globalLevel(
  d: ForInKeysOperands,
  { cursor, walksGlobal, ...locals }: GlobalObjectKeyLocals & Readonly<Record<"cursor" | "walksGlobal", number>>,
  body: (named: boolean) => NeutralInstr[],
  otherwise: NeutralInstr[],
): NeutralInstr[] {
  const { globalObject } = d;
  if (!globalObject) return otherwise;
  const get = (local: number): PlainInstr => ({ op: "local.get", index: local });
  return [
    ...isHeldObject([get(cursor)], [{ op: "global.get", index: globalObject.object }]),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        ...isHeldObject([get(cursor)], [get(0)]),
        { op: "i32.eqz" },
        { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
        ...eachGlobalObjectKey({ ...d, globalObject }, [get(cursor)], locals, body),
        { op: "i32.const", value: 1 },
        { op: "local.set", index: walksGlobal },
      ],
      else: otherwise,
    },
  ];
}
