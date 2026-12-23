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
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  DISTINCT_RECORD_INITIALIZER,
  type FreshRecordInitializer,
} from "../../../shared/contracts/ordinary-record-layout.js";
import type { NeutralInstr, PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { appendWitnessField, RECORD_WIDTH, shapeKey, type RecordLayout } from "./compact-record-storage.js";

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
  children: (op: NeutralInstr, rewrite: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr,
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

/** Each initializer keeps its own exact chain and row. The three-value state
 * also serves single-key absence. Ordinary stores retire either witness
 * before structural publication; compact parents cannot enter either cache. */
export function installParentAbsence(
  d: RecordLayout,
  { types, globals, functions }: Pick<PhysicalModuleStorage<NeutralInstr>, "types" | "globals" | "functions">,
  retire: number,
  children: (op: NeutralInstr, rewrite: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr,
) {
  function reserveRow(name: string) {
    const first = globals.length;
    const last = first + 1;
    const shape = first + 2;
    globals.push(
      { name: name + "First", type: nullableRef(d.object), mutable: true, init: [objectNull(d.object)] },
      { name: name + "Last", type: nullableRef(d.object), mutable: true, init: [objectNull(d.object)] },
      { name: name + "Row", type: nullableRef(d.shape), mutable: true, init: [objectNull(d.shape)] },
    );
    return { first, last, shape };
  }
  type Row = ReturnType<typeof reserveRow>;
  const distinct = reserveRow("recordParent");
  const generation = globals.length;
  globals.push({ name: "recordParentGeneration", type: { kind: "i32" }, mutable: true, init: [n(1)] });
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
  const clearRow = ({ first, last, shape }: Row): NeutralInstr[] => [
    objectNull(d.object),
    globalSet(first),
    objectNull(d.object),
    globalSet(last),
    objectNull(d.shape),
    globalSet(shape),
  ];
  const clearDistinct: NeutralInstr[] = [
    ...clearRow(distinct),
    // Zero disables append witnesses permanently. A retired generation
    // must never become current again, even after i32 overflow.
    globalGet(generation),
    ifEmpty([globalGet(generation), n(1), { op: "i32.add" }, globalSet(generation)]),
    globalGet(table),
    n(0),
    objectNull(d.hashedString),
    n(cacheWidth),
    { op: "sequence.fill", type: keys },
  ];
  const retireRow = ({ first, last }: Row, clear: NeutralInstr[]) =>
    addPrototypeRetirement(
      functions,
      d,
      retire,
      [get(0), globalGet(first), eq, get(0), globalGet(last), eq, { op: "i32.or" }],
      clear,
      children,
    );
  retireRow(distinct, clearDistinct);
  if (shared) retireRow(shared, clearRow(shared));

  // The identity proves only the immutable keys and end marker, never
  // parent absence. At most eight shapes (no record values) stay reachable.
  const layout = indexPhysicalTypes(types).entries[d.shape]?.definition;
  const fixedKeys =
    layout?.kind === "struct" &&
    layout.fields.length >= appendWitnessField &&
    layout.fields.slice(0, appendWitnessField).every((field) => !field.mutable);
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
    const index = globals.length;
    globals.push({
      name: "recordConstructorShape" + proven.size,
      type: nullableRef(d.shape),
      mutable: true,
      init: [objectNull(d.shape)],
    });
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
    appendProven(owner: number, shape: number, scratch: number): NeutralInstr[] {
      return [
        get(shape),
        recordGet(d.shape, appendWitnessField),
        globalGet(generation),
        tee(scratch),
        { op: "i32.eq" },
        get(scratch),
        eqz,
        eqz,
        and,
        get(owner),
        recordGet(d.object, O.proto),
        globalGet(distinct.first),
        eq,
        and,
      ];
    },
    rememberAppend(owner: number, shape: number): NeutralInstr[] {
      return [
        ...current(owner, distinct.first),
        ifEmpty([get(shape), globalGet(generation), recordSet(d.shape, appendWitnessField)]),
      ];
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
