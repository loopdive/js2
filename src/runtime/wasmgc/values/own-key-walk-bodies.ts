// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7377) The realm's one walk over an object's own keys, and the for-in key snapshot built on it. ObjectDefineProperties
 * (`object-static-bodies.ts`) and EnumerateObjectProperties both read every own key with its enumerable attribute in
 * the kernel's [[OwnPropertyKeys]] order; neither re-derives the order or the attribute. (#7710) The own-key lists
 * (`realm-array-bodies.ts`) walk it too, reading the attribute only for EnumerableOwnProperties.
 */
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import { argumentVectorEach, argumentVectorElement, type ArgumentVectorTypes } from "./argument-vector-bodies.js";
import { ordinaryParent, type BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";
import { enumeratedGlobal } from "./builtin-function-property-bodies.js";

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
  const { keys, index, key, word } = locals;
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
    ...list,
    { op: "local.set", index: keys },
    ...argumentVectorEach(d, [{ op: "local.get", index: keys }], index, 1, [
      ...argumentVectorElement(d, [{ op: "local.get", index: keys }], [{ op: "local.get", index }]),
      { op: "local.set", index: key },
      ...attribute,
      ...body,
    ]),
  ];
}

/** (#7739) A held receiver whose own keys the realm does not hold all of, with its catalog row's named abort. */
export interface PartialOwnKeyReceiver {
  readonly receiver: readonly NeutralInstr[];
  readonly abort: FuncHandle;
}

/**
 * The refusal before a walk that must see every own key: the named abort where the object `object` leaves is one of
 * `receivers`.
 */
export function abortAtPartialReceivers(
  sameValue: FuncHandle,
  receivers: readonly PartialOwnKeyReceiver[],
  object: readonly NeutralInstr[],
): NeutralInstr[] {
  return receivers.flatMap(({ receiver, abort }): NeutralInstr[] => [
    ...object,
    ...receiver,
    { op: "call", funcIdx: sameValue },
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
  /**
   * (#8045) Where an object carries `globalEnumeration` or (#8150) the realm holds a partially materialized prototype:
   * the kernel's list of its stored keys.
   */
  readonly storedOwnKeys?: FuncHandle;
}

/**
 * `js.object.for-in-keys(object) -> list`: EnumerateObjectProperties (§14.7.5.9) as a snapshot, the argument vector of
 * the string keys a for-in visits. `undefined` and `null` give the empty list (§14.7.5.6 step 6.b). An ordinary or a
 * function object of this realm (the carriers the kernel's `ownKeys` serves) is walked from itself along its
 * [[Prototype]] links to the end of the chain: each object's string keys in own-key order, a key already seen on the
 * way (enumerable or not) skipped, an enumerable one listed. Symbols are never listed. Keys added after the snapshot are
 * not visited, which the specification allows.
 *
 * Every other value aborts at run time (`unreachable`): a primitive needs ToObject and its wrapper's keys (a string's
 * indices), and an unknown carrier is no object the kernel can walk. So does a link that ends at an object whose
 * prototype the kernel has not settled (`ordinaryParent`'s gap) anywhere but at the realm's Object.prototype, whose
 * own properties are user additions only: the specification's are all non-enumerable, and nothing lies beyond it.
 *
 * (#8045) The Script's global object (`globalEnumeration`), as the walked object itself, lists its declared keys,
 * hides its hidden ones, then walks the keys it stores (a created or eval-instantiated property among them). (#8150) So
 * does a partially materialized prototype ({@link shapeLevel}), anywhere on the chain, without declared keys.
 */
export function buildForInKeysDefinition(d: ForInKeysOperands): SourceObjectDefinition {
  const [result, seen, cursor, next, keys, index, key, word, probe, hidden, atGlobal] = [
    1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11,
  ];
  const get = (local: number): PlainInstr => ({ op: "local.get", index: local });
  const set = (local: number): PlainInstr => ({ op: "local.set", index: local });
  const push = (list: number): NeutralInstr[] => [get(list), get(key), { op: "call", funcIdx: d.push }];
  const isSeen: NeutralInstr[] = [
    { op: "i32.const", value: 0 },
    set(hidden),
    ...argumentVectorEach(d, [get(seen)], probe, 1, [
      ...argumentVectorElement(d, [get(seen)], [get(probe)]),
      get(key),
      { op: "call", funcIdx: d.sameValue },
      { op: "if", blockType: { kind: "empty" }, then: [{ op: "i32.const", value: 1 }, set(hidden)] },
    ]),
    get(hidden),
  ];
  const objectList = shapeLevel(d, { cursor, key }, () => push(seen), [
    get(cursor),
    { op: "call", funcIdx: d.ownKeys },
  ]);
  const global = globalLevel(d, { result, seen, cursor, key, atGlobal }, push, objectList);
  // A string key not seen on the way: it hides any later one of its name, and is listed when enumerable.
  const visit: NeutralInstr[] = [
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
            ...global.storedKey,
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
  return {
    locals: [
      ...["result", "seen", "cursor", "next", "keys"].map((name) => ({ name, type: { kind: "externref" } as const })),
      { name: "index", type: { kind: "i32" } },
      { name: "key", type: { kind: "externref" } },
      ...["word", "probe", "hidden", ...global.locals].map((name) => ({ name, type: { kind: "i32" } as const })),
    ],
    body: [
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
          ...eachOwnKey(d, [get(cursor)], { keys, index, key, word }, visit, global.ownKeyList),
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
      whole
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

/**
 * (#8045) The for-in walk's handling of the global object `globalEnumeration` describes, where the realm holds it: the
 * own-key list of the object at `cursor`, which for the global object first lists its declared keys and marks its
 * hidden ones seen, and the abort of a stored array index `key` of the global object, which would precede them. A
 * global object reached as a prototype aborts: its declared keys would skip the seen test. Any other object's list is
 * `objectList`.
 */
function globalLevel(
  d: ForInKeysOperands,
  locals: {
    readonly result: number;
    readonly seen: number;
    readonly cursor: number;
    readonly key: number;
    readonly atGlobal: number;
  },
  push: (list: number) => NeutralInstr[],
  objectList: readonly NeutralInstr[],
): { readonly ownKeyList: NeutralInstr[]; readonly storedKey: NeutralInstr[]; readonly locals: readonly string[] } {
  const { result, seen, cursor, key, atGlobal } = locals;
  const get = (local: number): PlainInstr => ({ op: "local.get", index: local });
  const ownKeys = (funcIdx: FuncHandle): NeutralInstr[] => [get(cursor), { op: "call", funcIdx }];
  const enumerated = enumeratedGlobal(d);
  if (!enumerated) return { ownKeyList: [...objectList], storedKey: [], locals: [] };
  const listed = (names: readonly string[], lists: readonly number[]): NeutralInstr[] =>
    names.flatMap((name) => [...d.text(name), { op: "local.set", index: key }, ...lists.flatMap(push)]);
  const atLevel = (flag: number): NeutralInstr[] => [
    { op: "i32.const", value: flag },
    { op: "local.set", index: atGlobal },
  ];
  return {
    ownKeyList: [
      get(cursor),
      { op: "global.get", index: enumerated.global },
      { op: "call", funcIdx: d.sameValue },
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "externref" } },
        then: [
          get(cursor),
          get(0),
          { op: "call", funcIdx: d.sameValue },
          { op: "i32.eqz" },
          { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
          ...listed(enumerated.declared, [seen, result]),
          ...listed(enumerated.hidden, [seen]),
          ...atLevel(1),
          ...ownKeys(d.storedOwnKeys!),
        ],
        else: [...atLevel(0), ...objectList],
      },
    ],
    storedKey: [
      get(atGlobal),
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          get(key),
          { op: "call", funcIdx: d.arrayIndex },
          { op: "i64.const", value: 0n },
          { op: "i64.ge_s" },
          { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
        ],
      },
    ],
    locals: ["atGlobal"],
  };
}
