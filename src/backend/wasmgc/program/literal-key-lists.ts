// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A private for-in snapshot for a literal layout. The snapshot contains only immutable strings, never field values. */
import { arrayIndexOfKey } from "../../../shared/contracts/array-index.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY as capacity } from "../../../shared/contracts/ordinary-record-layout.js";
import {
  block,
  unlessSame,
  globalGet,
  i32Const as n,
  localGet as get,
  localTee as tee,
  miss,
  nullableRef,
  objectAs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { entryField, refuseUnlessEnumerable } from "../../../runtime/wasmgc/values/plain-own-entries.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD as P } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PackedCode, PackedFunction, PackedStorage } from "../../../wasm/physical/packed-code.js";
import type { LiteralTableSlots } from "./literal-tables.js";

interface Layout {
  keys: number[];
  places: number[];
}

/** The plain receiver and prototype guards precede the read of nextSeq. Only extend that block if the usual
 * sequence allocation and return of the completed private vector are present. */
function snapshotSite(code: PackedCode, fn: PackedFunction, object: number) {
  const first = code.start(fn.list);
  if (!code.is(first, "block")) return;
  const list = code.nestedIn(first)[0]!;
  const rows = code.rowsOf(list);
  const end = rows.length - 1;
  if (end < 3 || !code.is(rows[end]!, "return")) return;
  const vector = code.shallow(rows[end - 1]!);
  if (vector.op !== "record.new") return;
  // Match the span calculation before the first allocation, after admission of the entire chain.
  const reads = (row: number, field: number) => {
    const op = code.shallow(row);
    return op.op === "record.get" && op.type === object && op.field === field;
  };
  const at = rows.findIndex((row) => reads(row, O.nextSeq)) - 1;
  if (at < 0 || at + 4 >= end || !code.is(rows[at]!, "local.get")) return;
  const owner = code.word(rows[at]!, 0);
  if (
    !code.is(rows[at + 2]!, "local.tee") ||
    !code.is(rows[at + 3]!, "local.get", owner) ||
    !reads(rows[at + 4]!, O.count)
  )
    return;
  const allocation = rows.find((row) => code.is(row, "sequence.new_default"));
  if (allocation === undefined || allocation < rows[at]!) return;
  return { rows, at, owner, vector: vector.type, names: code.word(allocation, 0) };
}
type Site = NonNullable<ReturnType<typeof snapshotSite>>;

/** The table can have changed since construction. Every expected name must be live and at its original
 * position in the enumeration. The count excludes additional own properties. */
function probe(
  d: LiteralTableSlots,
  owner: number,
  { keys, places }: Layout,
  index: number,
  map: number,
): NeutralInstr {
  const type = { entryTypeIdx: d.propEntry };
  const at = { entry: map + 1 };
  return block([
    // A replacement may leave the count intact but advances the creation number.
    // Reject such tables before inspecting any buckets.
    get(owner),
    recordGet(d.object, O.nextSeq),
    n(keys.length),
    { op: "i32.ne" },
    miss,
    get(owner),
    recordGet(d.object, O.count),
    n(keys.length),
    { op: "i32.ne" },
    miss,
    get(owner),
    recordGet(d.object, O.props),
    tee(map),
    // A compact record has no table yet. The ordinary walk below can materialize it.
    { op: "object.is_null" },
    miss,
    get(map),
    { op: "sequence.length" },
    n(capacity),
    { op: "i32.ne" },
    miss,
    ...keys.flatMap((key, i): NeutralInstr[] => [
      get(map),
      n(places[i]!),
      { op: "sequence.get", type: d.propMap },
      tee(at.entry),
      { op: "object.is_null" },
      miss,
      ...entryField(type, at, P.key),
      globalGet(key),
      objectAs(COMPARABLE_OBJECT),
      ...unlessSame,
      ...refuseUnlessEnumerable(type, at, 0, flags.tombstone),
      ...entryField(type, at, P.seq),
      n(i),
      { op: "i32.ne" },
      miss,
    ]),
    globalGet(index),
    { op: "return" },
  ]);
}

function snapshot({ vector, names }: Site, keys: number[]) {
  const init: NeutralInstr[] = [
    n(keys.length),
    ...keys.map(globalGet),
    { op: "sequence.new_fixed", type: names, length: keys.length },
    { op: "record.new", type: vector },
  ];
  return { name: "literalKeyList" + keys.length, type: nullableRef(vector), mutable: false, init };
}

/** At most one unambiguous layout per small arity, observed during ordinary table placement. */
export class LiteralKeyLists {
  readonly #layouts = new Map<number, Layout | null>();
  constructor(readonly plan: NonNullable<LiteralTableSlots["keyLists"]>) {}
  observe(code: PackedCode, entries: readonly { text: string; key: number }[]) {
    const count = entries.length;
    if (
      count < 2 ||
      count > 4 ||
      this.#layouts.get(count) === null ||
      entries.some((e) => this.plan.deleted.has(e.text) || arrayIndexOfKey(e.text) !== undefined)
    )
      return;
    const keys = entries.map((e) => code.word(e.key, 0));
    const previous = this.#layouts.get(count);
    if (previous) {
      if (previous.keys.some((k, i) => keys[i] !== k)) this.#layouts.set(count, null);
      return;
    }
    const places: number[] = [];
    this.#layouts.set(count, { keys, places });
    return places;
  }
  install(mod: PackedStorage, d: LiteralTableSlots) {
    const { functions, code } = mod;
    const fn = functions[this.plan.target]!;
    const layouts = [...this.#layouts.values()].filter((x) => x !== null);
    if (!layouts.length) return;
    const site = snapshotSite(code, fn, d.object);
    if (!site) return;
    const map = 1 + fn.locals.length;
    const { at, rows, owner } = site;
    mod.globals = mod.globals.slice();
    const probes = layouts.map((layout) =>
      probe(d, owner, layout, mod.globals.push(snapshot(site, layout.keys)) - 1, map),
    );
    const body = code.add([...rows.slice(0, at), ...probes, ...rows.slice(at)]);
    const [first, ...rest] = code.rowsOf(fn.list);
    functions[this.plan.target] = {
      ...fn,
      list: code.add([{ of: first!, nested: [body] }, ...rest]),
      locals: [
        ...fn.locals,
        { name: "literalMap", type: nullableRef(d.propMap) },
        { name: "literalEntry", type: nullableRef(d.propEntry) },
      ],
    };
  }
}
