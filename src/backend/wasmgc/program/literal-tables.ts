// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NativeStringLayout } from "../../../runtime/wasmgc/values/string-layouts.js";
import { arrayIndexOfKey } from "../../../shared/contracts/array-index.js";
import { localGet, localSet, i32Const } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  freshOrdinaryDataEntry,
  guardOrdinaryObject,
} from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { knownPropertyTable, type KnownEntry } from "../../../runtime/wasmgc/values/known-property-table.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import {
  filledStorageFields,
  NATIVE_OBJECT_INITIAL_CAPACITY as capacity,
} from "../../../runtime/wasmgc/values/ordinary-object-storage-bodies.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { GlobalDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { CodeEntry, Packed, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { stackEffects } from "../../../wasm/physical/stack-effect.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { rowCallMatcher } from "../../../wasm/physical/validate-module.js";
import { LiteralKeyLists } from "./literal-key-lists.js";
import { literalName } from "./literal-property-key.js";
import {
  freshDefinitions,
  type FreshLiteral,
  isFullDescriptor,
  type LiteralReader,
} from "./fresh-literal-definitions.js";

export interface LiteralTableSlots {
  readonly set?: number;
  readonly literal?: number;
  readonly define?: number;
  readonly element?: number;
  readonly boxNumber?: number;
  readonly undefinedValue?: number;
  readonly stringWrapper?: number;
  readonly keyLists?: {
    readonly target: number;
    readonly deleted: ReadonlySet<string>;
    readonly text?: {
      readonly target: number;
      readonly separator: number;
      readonly truth: number;
      readonly strings: NativeStringLayout;
    };
  };
  readonly createWithPrototype: number;
  readonly object: number;
  readonly fields: number;
  readonly propMap: number;
  readonly propEntry: number;
  readonly hashedString: number;
}

const plain = flags.writable | flags.enumerable | flags.configurable;
const EMPTY = { kind: "empty" } as const;
const BLOCK: NeutralInstr = { op: "block", blockType: EMPTY, body: [] };

/** `key` is the row that pushes the key. */
type Entry = { readonly text: string; readonly key: number };

/** The runtime grows a table when the next insertion reaches 7/10 capacity. */
const entriesBeforeGrowth = (size: number) => Math.ceil((size * 7) / 10) - 1;
const MAX_LITERAL_ENTRIES = entriesBeforeGrowth(256);
// Class fields also emit the original definitions for a guard miss.
const MAX_FIELDS = 32;

function tableSize(count: number, size: number): number {
  while (count > entriesBeforeGrowth(size)) size *= 2;
  return size;
}

/** What stays the same for all functions of a module. */
interface LiteralPass {
  readonly d: LiteralTableSlots;
  readonly lists?: LiteralKeyLists;
  /** Whether a row calls the function `target`, if there is one. */
  readonly calls: (row: number, target: number | undefined) => boolean;
  readonly reader: LiteralReader;
  /** Whether a row allocates an object literal. */
  readonly allocates: (row: number) => boolean;
  /** Whether a list has an allocation or the definition of a class field, at any depth. */
  readonly isSought: (list: number) => boolean;
  /** The rows that push the prototype of an object literal. */
  readonly prototype: readonly number[];
}

/** Where the value of a class field ends that starts at `at`: a load, whose result may be kept in a local. */
function fieldValueEnd(
  { reader: { code }, d, calls }: LiteralPass,
  at: number,
  end: number,
  owner: number,
): number | undefined {
  if (at >= end) return;
  const load = code.is(at, "global.get") || (code.is(at, "local.get") && code.word(at, 0) !== owner);
  if (!load && !calls(at, d.undefinedValue)) return;
  return at + 1 < end && code.is(at + 1, "local.tee") && code.word(at + 1, 0) !== owner ? at + 2 : at + 1;
}

/** Definitions of class fields with distinct stable names. Only inert loads may compute their values: an initializer
 * that observes the receiver must see all preceding definitions. */
function fieldRun(pass: LiteralPass, start: number, to: number) {
  const { d, calls, reader } = pass;
  const { code } = reader;
  if (!code.is(start, "local.tee") && !code.is(start, "local.get")) return;
  const owner = code.word(start, 0);
  const entries: (Entry & { value: readonly [from: number, to: number] })[] = [];
  let end = start;
  while (entries.length < MAX_FIELDS && end + 1 < to) {
    if (end !== start && !code.is(end, "local.get", owner)) break;
    const key = end + 1;
    const text = reader.keyText(key);
    if (text === undefined || entries.some((entry) => entry.text === text)) break;
    const word = fieldValueEnd(pass, key + 1, to, owner);
    if (word === undefined || word + 1 >= to || !isFullDescriptor(code, word) || !calls(word + 1, d.element)) break;
    entries.push({ text, key, value: [key + 1, word] });
    end = word + 2;
  }
  if (entries.length >= 4) return { start, end, owner, entries };
}

type FieldRun = NonNullable<ReturnType<typeof fieldRun>>;

const rowsBetween = (from: number, to: number): number[] => Array.from({ length: to - from }, (_, at) => from + at);

/** The property table of `entries`, whose values are in the locals from `first` on. */
function literalTable(
  { d, lists, reader: { code } }: LiteralPass,
  entries: readonly Entry[],
  first: number,
  minimum: number = capacity,
): NeutralInstr[] {
  const size = tableSize(entries.length, minimum);
  return knownPropertyTable(
    { entryTypeIdx: d.propEntry, mapTypeIdx: d.propMap },
    size,
    entries.map(
      ({ text, key }, seq): KnownEntry => [
        text,
        freshOrdinaryDataEntry(
          d.propEntry,
          [code.instruction(key) as NeutralInstr, { op: "object.as", type: COMPARABLE_OBJECT }],
          [localGet(first + seq)],
          lists && arrayIndexOfKey(text) === undefined ? plain | flags.literalName : plain,
          seq,
        ),
      ],
    ),
    lists?.observe(code, entries, size),
  );
}

/** Evaluates the values in source order, then gives the empty object in the local `target` its table. */
function fillFields(pass: LiteralPass, run: FieldRun, first: number, target: number): CodeEntry[] {
  const count = [i32Const(run.entries.length)];
  const put = (field: number, value: NeutralInstr[]): NeutralInstr[] => [
    localGet(target),
    ...value,
    { op: "record.set", type: pass.d.object, field },
  ];
  return [
    ...run.entries.flatMap(({ value }, seq) => [...rowsBetween(...value), localSet(first + seq)]),
    ...put(OBJECT_FIELD.props, literalTable(pass, run.entries, first)),
    ...put(OBJECT_FIELD.nextSeq, count),
    ...put(OBJECT_FIELD.count, count),
  ];
}

/** Check before the first definition. Keep the receiver, prototype and
 * private elements. A miss runs the original instructions exactly once. */
function initializeFields(pass: LiteralPass, run: FieldRun, first: number): CodeEntry[] {
  const { d, reader } = pass;
  const { code } = reader;
  const { start, end, owner } = run;
  const target = first;
  const field = (field: number): NeutralInstr[] => [localGet(target), { op: "record.get", type: d.object, field }];
  const miss: NeutralInstr = { op: "br_if", depth: 0 };
  const guard: NeutralInstr[] = [
    localGet(owner),
    { op: "object.is", type: d.object },
    { op: "i32.eqz" },
    miss,
    localGet(owner),
    { op: "object.as", type: d.object },
    localSet(target),
    ...guardOrdinaryObject({ objectType: d.object, stringWrapperType: d.stringWrapper }, target, miss, 0),
    ...field(OBJECT_FIELD.count),
    miss,
    ...field(OBJECT_FIELD.tombstones),
    miss,
    ...field(OBJECT_FIELD.nextSeq),
    miss,
    ...field(OBJECT_FIELD.props),
    { op: "object.is_null" },
    miss,
    ...field(OBJECT_FIELD.props),
    { op: "sequence.length" },
    i32Const(capacity),
    { op: "i32.ne" },
    miss,
  ];
  const known = code.add([...guard, ...fillFields(pass, run, first + 1, target), { op: "br", depth: 1 }]);
  const both = code.add([{ of: BLOCK, nested: [known] }, localGet(owner), ...rowsBetween(start + 1, end)]);
  return [...(code.is(start, "local.tee") ? [localSet(owner)] : []), { of: BLOCK, nested: [both] }];
}

/** Collect the lists covered by handlers and the storage hints in the same walk.
 * Count definitions between literal allocations, including a trailing computed key.
 * Calls and aliases can still add keys and trigger ordinary growth. */
function bodyFacts({ reader, calls, d, allocates }: LiteralPass, root: number) {
  const { code } = reader;
  const guarded = new Set<number>();
  const small = capacity / 2;
  const limit = entriesBeforeGrowth(small);
  let fields = false;
  let minimum = small;
  let definitions = 0;
  code.walk(root, (row) => {
    if (code.is(row, "try_table")) for (const list of code.nestedIn(row)) code.innerFirst(list, guarded);
    if (!code.is(row, "call")) return;
    if (calls(row, d.element)) fields = true;
    if (minimum === capacity) return;
    if (allocates(row)) definitions = 0;
    else if (calls(row, d.set) || (reader.defines(row) && ++definitions > limit)) minimum = capacity;
  });
  return { guarded, fields, minimum };
}

function literalReader(mod: PackedStorage, d: LiteralTableSlots, calls: LiteralPass["calls"]): LiteralReader {
  const { code } = mod;
  const effectOf = stackEffects(mod);
  const effect = (row: number) => effectOf(code.shallow(row));
  return {
    code,
    effect,
    defines: (row) => calls(row, d.define),
    inert: (row) =>
      code.is(row, "call")
        ? calls(row, d.boxNumber)
        : !["function.call", "if", "block", "loop"].includes(code.name(row)) && effect(row) !== undefined,
    keyText: (row) =>
      code.is(row, "global.get")
        ? literalName((mod.globals as GlobalDef<NeutralInstr>[])[code.word(row, 0)], d)
        : undefined,
  };
}

/** Rows with their tables built in one step, and how many locals for values those use. Without any they are as before. */
type Rewritten = { readonly entries: readonly CodeEntry[]; readonly temps: number };

/**
 * The list `root` with its tables built in one step, as a new list if there are any. The new locals begin at `first`:
 * `target` for the object with the fields, where the function defines some, and `temps` ones for values.
 */
function populateBody(
  pass: LiteralPass,
  root: number,
  first: number,
  { guarded, fields, minimum }: ReturnType<typeof bodyFacts>,
) {
  const { d, reader, allocates, isSought, prototype } = pass;
  const { code } = reader;
  const values = fields ? first + 1 : first;
  // How many locals for values each list uses, those inside it included. A literal around it uses the next ones.
  const rewritten = new Map<number, { readonly list: number; readonly temps: number }>();

  /** Leaves the code of the values in its place, and makes the object behind it. */
  function rewriteLiteral({ owner, definitions }: FreshLiteral, isGuarded: boolean): Rewritten {
    const parts = definitions.map(({ from, receiver, value, end }) => ({
      before: rewriteRows(from, receiver, isGuarded),
      value: rewriteRows(value, end, isGuarded),
    }));
    const inner = Math.max(...parts.map(({ before, value }) => Math.max(before.temps, value.temps)));
    const first = values + inner;
    const entries: CodeEntry[] = [
      ...parts.flatMap(({ before, value }, seq) => [...before.entries, ...value.entries, localSet(first + seq)]),
      ...prototype,
      ...filledStorageFields(literalTable(pass, definitions, first, minimum), definitions.length, d.fields, 0),
      { op: "record.new", type: d.object },
      localSet(owner),
    ];
    return { entries, temps: inner + definitions.length };
  }

  /** `row` with the lists that took the place of those nested in it. */
  function rewriteRow(row: number): Rewritten {
    const inner = Array.from(code.nestedIn(row), (list) => rewritten.get(list) ?? { list, temps: 0 });
    const temps = Math.max(0, ...inner.map(({ temps }) => temps));
    return { entries: [temps ? { of: row, nested: inner.map(({ list }) => list) } : row], temps };
  }

  function rewriteRows(from: number, to: number, isGuarded: boolean): Rewritten {
    const entries: CodeEntry[] = [];
    let temps = 0;
    for (let row = from; row < to; ) {
      const literal = allocates(row)
        ? freshDefinitions(reader, row + 1, to, isGuarded, MAX_LITERAL_ENTRIES)
        : undefined;
      const run = fields && !literal ? fieldRun(pass, row, to) : undefined;
      const part = literal
        ? rewriteLiteral(literal, isGuarded)
        : run
          ? { entries: initializeFields(pass, run, first), temps: run.entries.length }
          : rewriteRow(row);
      for (const entry of part.entries) entries.push(entry);
      temps = Math.max(temps, part.temps);
      row = literal?.next ?? run?.end ?? row + 1;
    }
    return { entries, temps };
  }

  for (const list of code.innerFirst(root)) {
    if (!isSought(list)) continue;
    const { entries, temps } = rewriteRows(code.start(list), code.end(list), guarded.has(list));
    if (temps) rewritten.set(list, { list: code.add(entries), temps });
  }
  return rewritten.get(root);
}

/** Specialize literal allocation and field definitions after layout selection. */
export function populateLiteralTables<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  d: LiteralTableSlots,
  program: ReadonlySet<number>,
): Packed<M> {
  const { code } = mod;
  const calls = rowCallMatcher(mod);
  const maker = d.literal === undefined ? [] : code.rowsOf(mod.functions[d.literal]!.list);
  const [prototype, cast, make] = maker;
  const literal =
    maker.length === 3 &&
    code.is(prototype!, "call") &&
    code.is(cast!, "object.as", d.object) &&
    !code.isMarked(cast!, "nullable") &&
    calls(make!, d.createWithPrototype)
      ? d.literal
      : undefined;
  if (literal === undefined && d.element === undefined) return mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const pass: LiteralPass = {
    lists: d.keyLists && new LiteralKeyLists(d.keyLists),
    d,
    calls,
    reader: literalReader(mod, d, calls),
    allocates: (row) => calls(row, literal),
    isSought: code.holding((row) => calls(row, d.element) || calls(row, literal)),
    prototype: maker.slice(0, 2),
  };
  const functions = mod.functions.map((fn, index) => {
    if (!program.has(index) || !pass.isSought(fn.list)) return fn;
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return fn;
    const facts = bodyFacts(pass, fn.list);
    const populated = populateBody(pass, fn.list, sig.params.length + fn.locals.length, facts);
    if (!populated) return fn;
    const locals = Array.from({ length: populated.temps }, (_, i) => ({
      name: "literalValue" + i,
      type: { kind: "anyref" as const },
    }));
    return {
      ...fn,
      list: populated.list,
      locals: [
        ...fn.locals,
        ...(facts.fields ? [{ name: "fieldTarget", type: { kind: "ref_null" as const, typeIdx: d.object } }] : []),
        ...locals,
      ],
    };
  });
  const result = { ...mod, functions };
  pass.lists?.install(result, d);
  return result;
}
