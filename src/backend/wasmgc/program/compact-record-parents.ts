// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  globalGet,
  globalSet,
  recordGet,
  objectNull,
  nullableRef,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  DISTINCT_RECORD_INITIALIZER,
  type FreshRecordInitializer,
} from "../../../shared/contracts/ordinary-record-layout.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { RECORD_WIDTH, shapeKey, type RecordLayout } from "./compact-record-storage.js";

type ParentStorage = Pick<PhysicalModuleStorage<NeutralInstr>, "types" | "globals" | "functions">;
type ChildRewriter = (op: NeutralInstr, rewrite: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;

const cacheWidth = 256;
const eq = { op: "object.same" } as const;
const isNull = { op: "object.is_null" } as const;
const eqz = { op: "i32.eqz" } as const;
const and = { op: "i32.and" } as const;

/** Tie private prototype witnesses to the same storage and realm publication barriers. */
export function addPrototypeRetirement(
  functions: PhysicalModuleStorage<NeutralInstr>["functions"],
  owner: { readonly initialize: number; readonly state: number },
  retire: number,
  condition: NeutralInstr[],
  clear: NeutralInstr[],
  children: ChildRewriter,
  extraBindings: readonly number[] = [],
): void {
  const fn = functions[retire]!;
  functions[retire] = { ...fn, body: [...condition, ifEmpty(clear), ...fn.body] };
  const realm = functions[owner.initialize]!;
  function reset(ops: NeutralInstr[]): NeutralInstr[] {
    return ops.flatMap((op) =>
      op.op === "global.set" && (op.index === owner.state || extraBindings.includes(op.index))
        ? [...clear, op]
        : [children(op, reset)],
    );
  }
  functions[owner.initialize] = { ...realm, body: reset(realm.body) };
}

function reserveWitness(globals: ParentStorage["globals"], name: string, type: number) {
  return globals.push({ name, type: nullableRef(type), mutable: true, init: [objectNull(type)] }) - 1;
}

/** Reserve both caches and bind their invalidation before any client can publish a row. */
function reserveParentRows(
  d: RecordLayout,
  { types, globals, functions }: ParentStorage,
  retire: number,
  children: ChildRewriter,
) {
  function reserveRow(name: string) {
    const first = reserveWitness(globals, name + "First", d.object);
    const last = reserveWitness(globals, name + "Last", d.object);
    const shape = reserveWitness(globals, name + "Row", d.shape);
    const bag =
      d.retireBeforeFlags && d.sourceCallProbe ? reserveWitness(globals, name + "ConstructorBag", d.object) : undefined;
    const forget = bag === undefined ? [] : [objectNull(d.object), globalSet(bag)];
    return { first, last, shape, bag, forget };
  }
  type Row = ReturnType<typeof reserveRow>;
  const distinct = reserveRow("recordParent");
  // Every non-null entry proves absence on this exact prototype chain.
  // Reserve the table before installing the retirement barriers. The later
  // append pass sizes it to the selected edges, including zero for no sites.
  const append = d.recordsOnly ? undefined : { cache: globals.length, type: indexPhysicalTypes(types).entries.length };
  if (append) {
    types.push({ kind: "array", name: "$CompactAppendEdges", element: nullableRef(d.shape), mutable: true });
    globals.push({
      name: "compactAppendEdges",
      type: { kind: "ref", typeIdx: append.type },
      mutable: false,
      init: [n(0), { op: "sequence.new_default", type: append.type }],
    });
  }
  const keys = indexPhysicalTypes(types).entries.length;
  types.push({ kind: "array", name: "$AbsentRecordKeys", element: nullableRef(d.hashedString), mutable: true });
  const table = globals.length;
  globals.push({
    name: "recordParentAbsentKeys",
    type: { kind: "ref", typeIdx: keys },
    mutable: false,
    init: [n(cacheWidth), { op: "sequence.new_default", type: keys }],
  });
  const shared = d.initializers.some((id) => id !== d.records?.fresh) ? reserveRow("recordSharedParent") : undefined;
  const clearRow = ({ first, last, shape, forget }: Row): NeutralInstr[] => [
    ...forget,
    objectNull(d.object),
    globalSet(first),
    objectNull(d.object),
    globalSet(last),
    objectNull(d.shape),
    globalSet(shape),
  ];
  const clearDistinct: NeutralInstr[] = [
    ...clearRow(distinct),
    ...(append
      ? [
          globalGet(append.cache),
          n(0),
          objectNull(d.shape),
          globalGet(append.cache),
          { op: "sequence.length" } as const,
          { op: "sequence.fill", type: append.type } as const,
        ]
      : []),
    globalGet(table),
    n(0),
    objectNull(d.hashedString),
    n(cacheWidth),
    { op: "sequence.fill", type: keys },
  ];
  const retireRow = ({ first, last, bag }: Row, clear: NeutralInstr[]) =>
    addPrototypeRetirement(
      functions,
      d,
      retire,
      [
        get(0),
        globalGet(first),
        eq,
        get(0),
        globalGet(last),
        eq,
        { op: "i32.or" },
        ...(bag === undefined ? [] : [get(0), globalGet(bag), eq, { op: "i32.or" } as const]),
      ],
      clear,
      children,
    );
  retireRow(distinct, clearDistinct);
  if (shared) retireRow(shared, clearRow(shared));

  return { distinct, shared, append, keys, table, clearDistinct };
}

/** Each initializer keeps its own exact chain and row. The three-value state
 * also serves single-key absence. Ordinary stores retire either witness
 * before structural publication; compact parents cannot enter either cache. */
export function installParentAbsence(d: RecordLayout, storage: ParentStorage, retire: number, children: ChildRewriter) {
  const { distinct, shared, append, keys, table, clearDistinct } = reserveParentRows(d, storage, retire, children);
  const { types, globals } = storage;
  // The identity proves only the immutable keys and end marker, never
  // parent absence. At most eight shapes (no record values) stay reachable.
  const layout = indexPhysicalTypes(types).entries[d.shape]?.definition;
  const fixedKeys =
    layout?.kind === "struct" &&
    layout.fields.length === 3 + RECORD_WIDTH &&
    layout.fields.every((field) => !field.mutable);
  const proven = new Map<string, number>();
  function constructorProof(literals: readonly number[]) {
    if (
      !fixedKeys ||
      literals.length >= RECORD_WIDTH ||
      !literals.every((i) => literalPropertyKey(globals[i], d.hashedString))
    )
      return;
    const key = literals.join(",");
    const existing = proven.get(key);
    if (existing !== undefined || proven.size >= 8) return existing;
    const index = reserveWitness(globals, "recordConstructorShape" + proven.size, d.shape);
    proven.set(key, index);
    return index;
  }

  const current = (owner: number, first: number): NeutralInstr[] => [
    get(owner),
    recordGet(d.object, O.proto),
    globalGet(first),
    eq,
    globalGet(first),
    isNull,
    eqz,
    and,
  ];
  const entry = (hash: number): NeutralInstr[] => [globalGet(table), get(hash), n(cacheWidth - 1), and];
  const remember = (key: number, hash: number): NeutralInstr[] => [
    ...entry(hash),
    get(key),
    { op: "object.as", type: d.hashedString },
    { op: "sequence.set", type: keys },
  ];
  return {
    append,
    // Loading an edge proves that the row is bound and live. Only the
    // receiver's immediate prototype still needs to match.
    appendProven(owner: number): NeutralInstr[] {
      return [get(owner), recordGet(d.object, O.proto), globalGet(distinct.first), eq];
    },
    rememberAppend(owner: number, publish: NeutralInstr[]): NeutralInstr[] {
      return [...current(owner, distinct.first), ifEmpty(publish)];
    },
    // Only a successful constructor for the current row publishes a bag.
    // Replacing either parent or even just the row retires it. Different
    // constructor prefixes still have to match their own immutable keys.
    constructorWitness(initializer: FreshRecordInitializer, literals: readonly number[]) {
      const row = initializer === DISTINCT_RECORD_INITIALIZER ? distinct : shared;
      if (row?.bag === undefined) return;
      const proof = constructorProof(literals);
      if (proof !== undefined) return { bag: row.bag, first: row.first, shape: row.shape, proof };
    },
    constructorRow(
      initializer: FreshRecordInitializer,
      prototype: number,
      row: number,
      literals: readonly number[],
    ): NeutralInstr[] {
      const witness = initializer === DISTINCT_RECORD_INITIALIZER ? distinct : shared;
      if (!witness) throw new Error("Missing shared constructor parent cache");
      const { first, shape } = witness;
      const miss: NeutralInstr = { op: "br_if", depth: 0 };
      const proof = constructorProof(literals);
      // A mismatch leaves the constructor block, including from inside the cold if.
      const reject: NeutralInstr = { op: "br_if", depth: proof === undefined ? 0 : 1 };
      const check: NeutralInstr[] = [
        get(row),
        shapeKey(d, literals.length),
        isNull,
        eqz,
        reject,
        ...literals.flatMap((literal, position) => [
          get(row),
          shapeKey(d, position),
          globalGet(literal),
          eq,
          eqz,
          reject,
        ]),
      ];
      return [
        get(prototype),
        globalGet(first),
        eq,
        eqz,
        miss,
        globalGet(shape),
        tee(row),
        isNull,
        miss,
        ...(proof === undefined
          ? check
          : [get(row), globalGet(proof), eq, eqz, ifEmpty([...check, get(row), globalSet(proof)])]),
      ];
    },
    single(owner: number, key: number, hash: number, knownPair: number, guard: NeutralInstr[]): NeutralInstr[] {
      return [
        ...current(owner, distinct.first),
        { op: "local.tee", index: knownPair },
        ifEmpty([...entry(hash), { op: "sequence.get", type: keys }, get(key), eq, ifEmpty([n(1), { op: "return" }])]),
        ...guard,
        get(knownPair),
        ifEmpty(remember(key, hash)),
      ];
    },
    group(
      initializer: FreshRecordInitializer,
      owner: number,
      group: readonly { key: number; keyHash: number }[],
      parent: { cursor: number; next: number; depth: number },
      pending: number,
      guard: NeutralInstr[],
      buildRow: NeutralInstr,
    ): NeutralInstr[] {
      const rememberKeys = initializer === DISTINCT_RECORD_INITIALIZER;
      const row = rememberKeys ? distinct : shared;
      if (!row) throw new Error("Missing shared record parent cache");
      const { first, last, shape } = row;
      return [
        ...current(owner, first),
        globalGet(shape),
        isNull,
        eqz,
        and,
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "i32" } },
          then: [
            globalGet(shape),
            shapeKey(d, group.length),
            isNull,
            ...group.flatMap(({ key }, i): NeutralInstr[] => [
              globalGet(shape),
              shapeKey(d, i),
              get(key),
              { op: "object.as", type: d.hashedString },
              eq,
              and,
            ]),
          ],
          else: [n(0)],
        },
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [globalGet(shape), set(pending)],
          else: [
            ...guard,
            buildRow,
            get(parent.depth),
            n(2),
            { op: "i32.eq" },
            ifEmpty([
              get(owner),
              recordGet(d.object, O.proto),
              set(parent.next),
              get(parent.next),
              { op: "object.is", type: d.record },
              eqz,
              get(parent.cursor),
              { op: "object.is", type: d.record },
              eqz,
              and,
              ifEmpty([
                ...(rememberKeys
                  ? [
                      get(parent.next),
                      globalGet(first),
                      eq,
                      get(parent.cursor),
                      globalGet(last),
                      eq,
                      and,
                      eqz,
                      ifEmpty(clearDistinct),
                    ]
                  : []),
                ...row.forget,
                get(parent.next),
                globalSet(first),
                get(parent.cursor),
                globalSet(last),
                get(pending),
                globalSet(shape),
                ...(rememberKeys ? group.flatMap(({ key, keyHash }) => remember(key, keyHash)) : []),
              ]),
            ]),
          ],
        },
      ];
    },
  };
}

export type ParentAbsence = ReturnType<typeof installParentAbsence>;
