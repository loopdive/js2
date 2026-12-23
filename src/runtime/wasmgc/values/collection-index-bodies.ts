// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8482) The hash index of a keyed collection's entries (`realm-collection-bodies.ts`): a table with a power of two of
 * slots, open addressing with linear probing. A slot is two numbers, the hash of a key and one more than the entry's
 * index, zero in a free slot. A removed entry keeps its slot, whose key no longer equals any, until a new entry with the
 * same hash takes it, so that a key removed and set again in turn stays at one slot, or until the table is made anew,
 * which takes over the live entries with their hashes.
 *
 * A collection's string keys are hashed by a sample of their code units (`string-sample-hash.ts`) until more
 * than {@link TOLERATED} of them share a hash, and by all from then on.
 *
 * A collection has no index while it has at most {@link SCANNED_ENTRIES} entries after its leading removed ones.
 */
import type { FuncHandle, Instr, LocalDef } from "../../../wasm/model/instructions.js";
import {
  counterLoopInstrs,
  i32Const,
  i32Local,
  ifEmpty,
  increment,
  localGet,
  localSet,
  localTee,
  whileLoopInstrs,
} from "./emit-idioms.js";

/** Up to so many entries a lookup compares each key. */
const SCANNED_ENTRIES = 8;
/** So many entries with the hash of a new key are compared with it at each look-up without a remedy. */
const TOLERATED = 16;

/** The type of a table. */
export interface CollectionIndexTable {
  readonly indexTypeIdx: number;
}
export interface CollectionIndexOperands extends CollectionIndexTable {
  readonly keyHash: FuncHandle;
  readonly indexAdd: FuncHandle;
}
/**
 * The parts of the collection's storage, whose layout `realm-collection-bodies.ts` owns, as instructions that push
 * them, or store what `value` pushes.
 */
export interface IndexedCollection {
  /** The collection, as the function {@link buildIndexAddDefinition} takes it. */
  readonly self: Instr[];
  readonly table: Instr[];
  readonly filled: Instr[];
  readonly first: Instr[];
  readonly size: Instr[];
  /** Whether its strings are hashed whole. */
  readonly whole: Instr[];
  /** The number of entries ever appended. */
  readonly used: Instr[];
  setTable(value: Instr[]): Instr[];
  setFilled(value: Instr[]): Instr[];
  setWhole(value: Instr[]): Instr[];
  /** The key of the entry at the index `index` pushes, and whether that entry is live. */
  keyAt(index: Instr[]): Instr[];
  isLive(index: Instr[]): Instr[];
}

const plus = (value: Instr[], added: number): Instr[] => [...value, i32Const(added), { op: "i32.add" }];
const where = (condition: Instr[], then: Instr[]): Instr[] => [...condition, ifEmpty(then)];
const tableType = (d: CollectionIndexTable) => ({ kind: "ref_null", typeIdx: d.indexTypeIdx }) as const;

/** What `array.get` and `array.set` take for a part of the slot at the position `at`: 0 its hash, 1 its entry. */
const cell = (table: number, at: number, part: 0 | 1): Instr[] => [
  localGet(table),
  ...(part === 0 ? [localGet(at)] : plus([localGet(at)], 1)),
];
const readCell = (d: CollectionIndexTable, table: number, at: number, part: 0 | 1): Instr[] => [
  ...cell(table, at, part),
  { op: "array.get", typeIdx: d.indexTypeIdx },
];
/** Sets `at` to the position `position` pushes, wrapped at the table's end. */
const probeAt = (table: number, at: number, position: Instr[]): Instr[] => [
  ...position,
  localGet(table),
  { op: "array.len" },
  i32Const(1),
  { op: "i32.sub" },
  { op: "i32.and" },
  localSet(at),
];
/** Runs `body` for each taken slot from the hash's on; `br 1` in it leaves the loop with `at` at that slot. */
const probeTaken = (
  d: CollectionIndexTable,
  { table, hash, at }: { readonly table: number; readonly hash: number; readonly at: number },
  body: Instr[],
): Instr[] => [
  ...probeAt(table, at, [localGet(hash), i32Const(1), { op: "i32.shl" }]),
  ...whileLoopInstrs<Instr>([
    ...readCell(d, table, at, 1),
    { op: "i32.eqz" },
    { op: "br_if", depth: 1 },
    ...body,
    ...probeAt(table, at, plus([localGet(at)], 2)),
  ]),
];

const sameHash = (d: CollectionIndexTable, table: number, hash: number, at: number): Instr[] => [
  ...readCell(d, table, at, 0),
  localGet(hash),
  { op: "i32.eq" },
];

/** The index of the entry in a taken slot. */
const entryAt = (d: CollectionIndexTable, table: number, at: number): Instr[] => plus(readCell(d, table, at, 1), -1);

/**
 * `(collection, hash, entry) -> shared`: the new entry into the index of `c`, the collection, past `shared` live ones of
 * the same hash: into the first slot from the hash's on that is free, or whose entry of that hash is removed. The slot
 * of a removed one stays taken, so every other key is still found past it, and the new key is in no later slot, since
 * it was looked for before.
 */
export function buildIndexAddDefinition(
  d: CollectionIndexTable,
  c: IndexedCollection,
): { locals: LocalDef[]; body: Instr[] } {
  const [HASH, ENTRY, TABLE, AT, SHARED] = [1, 2, 3, 4, 5] as const;
  const put = (part: 0 | 1, value: number): Instr[] => [
    ...cell(TABLE, AT, part),
    localGet(value),
    { op: "array.set", typeIdx: d.indexTypeIdx },
  ];
  const passLive: Instr[] = where(sameHash(d, TABLE, HASH, AT), [
    ...c.isLive(entryAt(d, TABLE, AT)),
    ifEmpty(increment(SHARED), [{ op: "br", depth: 3 }]),
  ]);
  return {
    locals: [{ name: "table", type: tableType(d) }, i32Local("at"), i32Local("shared")],
    body: [
      ...c.table,
      localSet(TABLE),
      ...probeTaken(d, { table: TABLE, hash: HASH, at: AT }, passLive),
      ...c.setFilled([...c.filled, ...readCell(d, TABLE, AT, 1), { op: "i32.eqz" }, { op: "i32.add" }]),
      ...put(0, HASH),
      ...put(1, ENTRY),
      localGet(SHARED),
    ],
  };
}

/**
 * Leaves the function with `found` where a slot of the table in the local `table` has the hash of `key` (the operands of
 * the hash function) and an entry whose key `equals` it, the entry's index then being in `entry`. Goes on where a free
 * slot ends the probe, with the key's hash in `hash`.
 */
export function findIndexed(
  d: CollectionIndexOperands,
  slots: { readonly table: number; readonly hash: number; readonly at: number; readonly entry: number },
  key: Instr[],
  equals: Instr[],
  found: Instr[],
): Instr[] {
  const { table, hash, at, entry } = slots;
  return [
    ...key,
    { op: "call", funcIdx: d.keyHash },
    localSet(hash),
    ...probeTaken(
      d,
      slots,
      where(sameHash(d, table, hash, at), [...entryAt(d, table, at), localSet(entry), ...where(equals, found)]),
    ),
  ];
}

/** The locals of {@link indexLastEntry}, from `base` on. */
export const indexLastEntryLocals = (d: CollectionIndexOperands): LocalDef[] => [
  { name: "table", type: tableType(d) },
  { name: "old", type: tableType(d) },
  i32Local("at"),
];

/**
 * The entry just appended to `c` into its index; the local `hash` has the hash of its key where there is an index. That
 * is made where the collection outgrows a scan, and made anew with the live entries where more than half its slots
 * would be taken, or, with whole strings, where too many share a hash.
 */
export function indexLastEntry(d: CollectionIndexOperands, c: IndexedCollection, hash: number, base: number): Instr[] {
  const [TABLE, OLD, AT] = [base, base + 1, base + 2] as const;
  /** Leaves the number of live entries with the same hash on the stack. */
  const add = (keyHash: Instr[], entry: Instr[]): Instr[] => [
    ...c.self,
    ...keyHash,
    ...entry,
    { op: "call", funcIdx: d.indexAdd },
  ];
  /** An empty table, two numbers for each of the least power of two of slots that is at least four times the entries. */
  const newTable: Instr[] = [
    i32Const(2),
    i32Const(32),
    ...c.size,
    i32Const(4),
    { op: "i32.mul" },
    i32Const(1),
    { op: "i32.sub" },
    { op: "i32.clz" },
    { op: "i32.sub" },
    { op: "i32.shl" },
    { op: "array.new_default", typeIdx: d.indexTypeIdx },
    localSet(TABLE),
    ...c.setTable([localGet(TABLE)]),
    ...c.setFilled([i32Const(0)]),
  ];
  const fromOldTable: Instr[] = [
    localGet(TABLE),
    localSet(OLD),
    ...newTable,
    ...counterLoopInstrs<Instr>({
      i: AT,
      bound: [localGet(OLD), { op: "array.len" }],
      step: 2,
      body: where(
        readCell(d, OLD, AT, 1),
        where(c.isLive(entryAt(d, OLD, AT)), [
          ...add(readCell(d, OLD, AT, 0), readCell(d, OLD, AT, 1)),
          { op: "drop" },
        ]),
      ),
    }),
  ];
  const fromEntries: Instr[] = [
    ...newTable,
    ...c.first,
    localSet(AT),
    ...counterLoopInstrs<Instr>({
      i: AT,
      bound: c.used,
      body: where(c.isLive([localGet(AT)]), [
        ...add([...c.keyAt([localGet(AT)]), ...c.whole, { op: "call", funcIdx: d.keyHash }], plus([localGet(AT)], 1)),
        { op: "drop" },
      ]),
    }),
  ];
  const few: Instr[] = [...c.used, ...c.first, { op: "i32.sub" }, i32Const(SCANNED_ENTRIES), { op: "i32.le_s" }];
  const crowded: Instr[] = [
    ...plus(c.filled, 1),
    i32Const(4),
    { op: "i32.mul" },
    localGet(TABLE),
    { op: "array.len" },
    { op: "i32.gt_s" },
  ];
  return [
    ...c.table,
    localTee(TABLE),
    { op: "ref.is_null" },
    ifEmpty(where(few, [{ op: "return" }]), [
      ...where(crowded, fromOldTable),
      ...add([localGet(hash)], c.used),
      i32Const(TOLERATED),
      { op: "i32.le_s" },
      ...c.whole,
      { op: "i32.or" },
      ifEmpty([{ op: "return" }]),
      ...c.setWhole([i32Const(1)]),
    ]),
    ...fromEntries,
  ];
}
