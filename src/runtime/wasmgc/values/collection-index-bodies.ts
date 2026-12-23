// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8482) The hash index of a keyed collection's entries (`realm-collection-bodies.ts`): a table with a power of two of
 * slots, open addressing with linear probing. A slot is two numbers, the hash of a key and one more than the entry's
 * index, zero in a free slot. A removed entry keeps its slot, whose key no longer equals any, until the table is made
 * anew, which takes over the live entries with their hashes.
 *
 * A collection has no index while it has at most {@link SCANNED_ENTRIES} entries after its leading removed ones.
 */
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import { counterLoopInstrs } from "./emit-idioms.js";

/** Up to so many entries a lookup compares each key. */
const SCANNED_ENTRIES = 8;
/** The length of the first table: 32 slots. */
const FIRST_LENGTH = 64;

/** What the index's bodies read of the collection's storage, whose layout `realm-collection-bodies.ts` owns. */
export interface CollectionIndexOperands {
  readonly indexTypeIdx: number;
  readonly keyHash: FuncHandle;
  readonly indexAdd: FuncHandle;
}
/** The collection's parts as instructions that push them, or store what `value` pushes. */
export interface IndexedCollection {
  readonly table: Instr[];
  readonly filled: Instr[];
  readonly first: Instr[];
  readonly size: Instr[];
  /** The number of entries ever appended. */
  readonly used: Instr[];
  setTable(value: Instr[]): Instr[];
  setFilled(value: Instr[]): Instr[];
  /** The key of the entry at the index `index` pushes, and whether that entry is live. */
  keyAt(index: Instr[]): Instr[];
  isLive(index: Instr[]): Instr[];
}

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const i32 = (value: number): Instr => ({ op: "i32.const", value });
const plus = (value: Instr[], added: number): Instr[] => [...value, i32(added), { op: "i32.add" }];
const where = (condition: Instr[], then: Instr[]): Instr[] => [
  ...condition,
  { op: "if", blockType: { kind: "empty" }, then },
];
const tableType = (d: CollectionIndexOperands) => ({ kind: "ref_null", typeIdx: d.indexTypeIdx }) as const;

/** The table's number at the position `at`, the slot's hash, or at `at + 1`, its entry. */
const cell = (d: CollectionIndexOperands, table: number, at: number, part: 0 | 1): Instr[] => [
  get(table),
  ...(part === 0 ? [get(at)] : plus([get(at)], 1)),
  { op: "array.get", typeIdx: d.indexTypeIdx },
];
/** Sets `at` to the first position the hash `hash` pushes is looked for at, then to the one after `at`. */
const wrapped = (table: number, position: Instr[]): Instr[] => [
  ...position,
  get(table),
  { op: "array.len" },
  i32(1),
  { op: "i32.sub" },
  { op: "i32.and" },
];
const startProbe = (table: number, hash: number, at: number): Instr[] => [
  ...wrapped(table, [get(hash), i32(1), { op: "i32.shl" }]),
  set(at),
];
const nextProbe = (table: number, at: number): Instr[] => [...wrapped(table, plus([get(at)], 2)), set(at)];
const loop = (body: Instr[]): Instr => ({ op: "loop", blockType: { kind: "empty" }, body });

/** `(table, hash, entry)`: the entry into the first free slot from the hash's on. */
export function buildIndexAddDefinition(d: CollectionIndexOperands): { locals: LocalDef[]; body: Instr[] } {
  const [TABLE, HASH, ENTRY, AT] = [0, 1, 2, 3] as const;
  const put = (part: 0 | 1, value: number): Instr[] => [
    get(TABLE),
    ...(part === 0 ? [get(AT)] : plus([get(AT)], 1)),
    get(value),
    { op: "array.set", typeIdx: d.indexTypeIdx },
  ];
  return {
    locals: [{ name: "at", type: { kind: "i32" } }],
    body: [
      ...startProbe(TABLE, HASH, AT),
      loop(where(cell(d, TABLE, AT, 1), [...nextProbe(TABLE, AT), { op: "br", depth: 1 }])),
      ...put(0, HASH),
      ...put(1, ENTRY),
    ],
  };
}

/**
 * Leaves the function with `found(entry index)` where a slot of the table in the local `table` has the hash of the key
 * `key` pushes and an entry whose key `equals` it; goes on where a free slot ends the probe. The locals `at`, `hash`
 * and `entry` are the search's own.
 */
export function findIndexed(
  d: CollectionIndexOperands,
  {
    table,
    hash,
    at,
    entry,
  }: { readonly table: number; readonly hash: number; readonly at: number; readonly entry: number },
  key: Instr[],
  equals: Instr[],
  found: Instr[],
): Instr[] {
  return [
    ...key,
    { op: "call", funcIdx: d.keyHash },
    set(hash),
    ...startProbe(table, hash, at),
    loop(
      where(
        [...cell(d, table, at, 1), { op: "local.tee", index: entry }],
        [
          ...where(
            [...cell(d, table, at, 0), get(hash), { op: "i32.eq" }],
            [...plus([get(entry)], -1), set(entry), ...where(equals, found)],
          ),
          ...nextProbe(table, at),
          { op: "br", depth: 1 },
        ],
      ),
    ),
  ];
}

/** The locals of {@link indexLastEntry}, from `base` on. */
export const indexLastEntryLocals = (d: CollectionIndexOperands): LocalDef[] => [
  { name: "table", type: tableType(d) },
  { name: "old", type: tableType(d) },
  { name: "at", type: { kind: "i32" } },
];

/**
 * The entry just appended to `c` into its index, which is made where the collection outgrows a scan, and made anew with
 * the live entries where more than half its slots would be taken: four times as many slots as those need.
 */
export function indexLastEntry(d: CollectionIndexOperands, c: IndexedCollection, base: number): Instr[] {
  const [TABLE, OLD, AT] = [base, base + 1, base + 2] as const;
  const add = (hash: Instr[], entry: Instr[]): Instr[] => [
    get(TABLE),
    ...hash,
    ...entry,
    { op: "call", funcIdx: d.indexAdd },
    ...c.setFilled(plus(c.filled, 1)),
  ];
  const addEntry = (index: Instr[]): Instr[] =>
    add([...c.keyAt(index), { op: "call", funcIdx: d.keyHash }], plus(index, 1));
  const newTable = (length: Instr[]): Instr[] => [
    ...length,
    { op: "array.new_default", typeIdx: d.indexTypeIdx },
    set(TABLE),
    ...c.setTable([get(TABLE)]),
    ...c.setFilled([i32(0)]),
  ];
  /** Two numbers for each of the least power of two of slots that is at least four times the live entries. */
  const length: Instr[] = [
    i32(2),
    i32(32),
    ...c.size,
    i32(4),
    { op: "i32.mul" },
    i32(1),
    { op: "i32.sub" },
    { op: "i32.clz" },
    { op: "i32.sub" },
    { op: "i32.shl" },
  ];
  const first: Instr[] = [
    ...where([...c.used, ...c.first, { op: "i32.sub" }, i32(SCANNED_ENTRIES), { op: "i32.le_s" }], [{ op: "return" }]),
    ...newTable([i32(FIRST_LENGTH)]),
    ...c.first,
    set(AT),
    ...counterLoopInstrs<Instr>({ i: AT, bound: c.used, body: where(c.isLive([get(AT)]), addEntry([get(AT)])) }),
    { op: "return" },
  ];
  const anew: Instr[] = [
    get(TABLE),
    set(OLD),
    ...newTable(length),
    i32(0),
    set(AT),
    ...counterLoopInstrs<Instr>({
      i: AT,
      bound: [get(OLD), { op: "array.len" }],
      step: 2,
      body: where(
        cell(d, OLD, AT, 1),
        where(c.isLive(plus(cell(d, OLD, AT, 1), -1)), add(cell(d, OLD, AT, 0), cell(d, OLD, AT, 1))),
      ),
    }),
  ];
  return [
    ...c.table,
    { op: "local.tee", index: TABLE },
    { op: "ref.is_null" },
    { op: "if", blockType: { kind: "empty" }, then: first },
    ...where(
      [...plus(c.filled, 1), i32(4), { op: "i32.mul" }, get(TABLE), { op: "array.len" }, { op: "i32.gt_s" }],
      anew,
    ),
    ...addEntry(plus(c.used, -1)),
  ];
}
