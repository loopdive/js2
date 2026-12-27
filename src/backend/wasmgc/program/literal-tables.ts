// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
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
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { rewriteChildren, walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { callersOf, contains, seek, type Sought } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { projectionRewriter } from "./closed-projection.js";
import { literalName } from "./literal-property-key.js";
import {
  freshDefinitions,
  type FreshLiteral,
  type LiteralReader,
  MAX_DEFINITIONS,
} from "./fresh-literal-definitions.js";
import { stackEffect } from "./operand-start.js";

export interface LiteralTableSlots {
  readonly literal?: number;
  readonly define?: number;
  readonly element?: number;
  readonly boxNumber?: number;
  readonly undefinedValue?: number;
  readonly stringWrapper?: number;
  readonly createWithPrototype: number;
  readonly object: number;
  readonly fields: number;
  readonly propMap: number;
  readonly propEntry: number;
  readonly hashedString: number;
}

const plain = flags.writable | flags.enumerable | flags.configurable;
type Module = PhysicalModuleStorage<NeutralInstr>;
type Match = ReturnType<typeof directCallMatcher>;

type Entry = { readonly text: string; readonly key: NeutralInstr };
/** The entries of one new table, and its capacity: the one that defining them one after the other ends with. */
type Table = { readonly entries: readonly Entry[]; readonly size: number };

function tableOf(entries: readonly Entry[]): Table {
  let size: number = capacity;
  for (let count = 1; count <= entries.length; count++) if (count * 10 >= size * 7) size *= 2;
  return { entries, size };
}

/** Where the value of a class field ends that starts at `at`: a load, whose result may be kept in a local. */
function fieldValueEnd(ops: NeutralInstr[], at: number, owner: number, d: LiteralTableSlots, match: Match) {
  const value = ops[at];
  const load = value?.op === "global.get" || (value?.op === "local.get" && value.index !== owner);
  if (!load && !(d.undefinedValue !== undefined && match(value, d.undefinedValue))) return;
  const next = ops[at + 1];
  return at + (next?.op === "local.tee" && next.index !== owner ? 2 : 1);
}

/** Definitions of class fields with distinct stable names. Only inert loads may compute their values: an initializer
 * that observes the receiver must see all preceding definitions. */
function fieldRun(mod: Module, d: LiteralTableSlots, ops: NeutralInstr[], start: number, match: Match) {
  const owner = ops[start];
  if (d.element === undefined || (owner?.op !== "local.tee" && owner?.op !== "local.get")) return;
  const entries: (Entry & { value: NeutralInstr[] })[] = [];
  let end = start;
  while (entries.length < MAX_DEFINITIONS) {
    const receiver = ops[end];
    if (end !== start && (receiver?.op !== "local.get" || receiver.index !== owner.index)) break;
    const key = ops[end + 1];
    if (key?.op !== "global.get") break;
    const word = fieldValueEnd(ops, end + 2, owner.index, d, match);
    if (word === undefined) break;
    const attr = ops[word];
    if (attr?.op !== "f64.const" || attr.value !== FULL_DATA_DESCRIPTOR || !match(ops[word + 1], d.element)) break;
    const text = literalName(mod.globals[key.index], d);
    if (text === undefined || entries.some((entry) => entry.text === text)) break;
    entries.push({ text, key, value: ops.slice(end + 2, word) });
    end = word + 2;
  }
  if (entries.length >= 4) return { end, owner: owner.index, ...tableOf(entries), entries };
}

type FieldRun = NonNullable<ReturnType<typeof fieldRun>>;

/** The property table of `entries`, whose values are in the locals from `first` on. */
const literalTable = (d: LiteralTableSlots, { entries, size }: Table, first: number): NeutralInstr[] =>
  knownPropertyTable(
    { entryTypeIdx: d.propEntry, mapTypeIdx: d.propMap },
    size,
    entries.map(
      ({ text, key }, seq): KnownEntry => [
        text,
        freshOrdinaryDataEntry(
          d.propEntry,
          [key, { op: "object.as", type: COMPARABLE_OBJECT }],
          [localGet(first + seq)],
          plain,
          seq,
        ),
      ],
    ),
  );

/** Evaluates the values in source order, then gives the empty object in the local `target` its table. */
function fillFields(d: LiteralTableSlots, run: FieldRun, first: number, target: number): NeutralInstr[] {
  const count = [i32Const(run.entries.length)];
  const put = (field: number, value: NeutralInstr[]): NeutralInstr[] => [
    localGet(target),
    ...value,
    { op: "record.set", type: d.object, field },
  ];
  return [
    ...run.entries.flatMap(({ value }, seq) => [...value, localSet(first + seq)]),
    ...put(OBJECT_FIELD.props, literalTable(d, run, first)),
    ...put(OBJECT_FIELD.nextSeq, count),
    ...put(OBJECT_FIELD.count, count),
  ];
}

/** Check before the first definition. Keep the receiver, prototype and
 * private elements. A miss runs the original instructions exactly once. */
function initializeFields(
  d: LiteralTableSlots,
  run: FieldRun,
  first: number,
  original: NeutralInstr[],
): NeutralInstr[] {
  const { owner } = run;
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
  const blockType = { kind: "empty" } as const;
  return [
    ...(original[0]?.op === "local.tee" ? [localSet(owner)] : []),
    {
      op: "block",
      blockType,
      body: [
        { op: "block", blockType, body: [...guard, ...fillFields(d, run, first + 1, target), { op: "br", depth: 1 }] },
        localGet(owner),
        ...original.slice(1),
      ],
    },
  ];
}

/** The lists of `body` whose exceptions a handler of the same function can catch. */
function guardedLists(body: NeutralInstr[]): ReadonlySet<readonly NeutralInstr[]> {
  const guarded = new Set<readonly NeutralInstr[]>();
  walkInstructionDag(body, (op) => {
    if (op.op === "try_table") walkInstructionDag(op.body, () => {}, guarded);
  });
  return guarded;
}

function literalReader(
  mod: Module,
  d: LiteralTableSlots,
  types: ReturnType<typeof indexPhysicalTypes>["entries"],
  match: Match,
): LiteralReader {
  const effect = (op: NeutralInstr) => stackEffect(mod, types, op);
  return {
    effect,
    defines: (op) => d.define !== undefined && match(op, d.define),
    inert: (op) =>
      op.op === "call"
        ? d.boxNumber !== undefined && match(op, d.boxNumber)
        : !["function.call", "if", "block", "loop"].includes(op.op) && effect(op) !== undefined,
    keyText: (key) => (key?.op === "global.get" ? literalName(mod.globals[key.index], d) : undefined),
  };
}

/** What stays the same for all functions of a module. */
interface LiteralPass {
  readonly mod: Module;
  readonly d: LiteralTableSlots;
  readonly match: Match;
  /** The calls that allocate a literal or define a class field. */
  readonly sought: Sought;
  readonly reader: LiteralReader;
  /** The call that allocates an object literal, and what pushes the new object's prototype instead. */
  readonly allocates: (op: NeutralInstr) => boolean;
  readonly prototype: readonly NeutralInstr[];
}

/**
 * `body` with its tables built in one step. The new locals begin at `first`: `target` for the object with the fields,
 * where the function defines some, and `temps` ones for values.
 */
function populateBody(
  { mod, d, match, sought, reader, allocates, prototype }: LiteralPass,
  root: NeutralInstr[],
  first: number,
  fields: boolean,
) {
  const values = fields ? first + 1 : first;
  const guarded = guardedLists(root);
  // How many locals for values each list uses, those inside it included. A literal around it uses the next ones.
  const used = new WeakMap<NeutralInstr[], number>();
  type Child = (ops: NeutralInstr[]) => NeutralInstr[];
  type Rewritten = { readonly code: NeutralInstr[]; readonly temps: number };

  /** Leaves the code of the values in its place, and makes the object behind it. */
  function rewriteLiteral({ owner, definitions }: FreshLiteral, rewriteSlice: (from: number, to: number) => Rewritten) {
    const parts = definitions.map(({ from, receiver, value, end }) => ({
      before: rewriteSlice(from, receiver),
      value: rewriteSlice(value, end),
    }));
    const inner = Math.max(...parts.map(({ before, value }) => Math.max(before.temps, value.temps)));
    const first = values + inner;
    const code: NeutralInstr[] = [
      ...parts.flatMap(({ before, value }, seq) => [...before.code, ...value.code, localSet(first + seq)]),
      ...prototype,
      ...filledStorageFields(literalTable(d, tableOf(definitions), first), definitions.length, d.fields, 0),
      { op: "record.new", type: d.object },
      localSet(owner),
    ];
    return { code, temps: inner + definitions.length };
  }

  function rewriteList(ops: NeutralInstr[], child: Child, isGuarded: boolean): Rewritten {
    const code: NeutralInstr[] = [];
    let temps = 0;
    const append = (part: Rewritten) => {
      for (const op of part.code) code.push(op);
      temps = Math.max(temps, part.temps);
    };
    for (let at = 0; at < ops.length; ) {
      const op = ops[at]!;
      const literal = allocates(op) ? freshDefinitions(ops, at + 1, isGuarded, reader) : undefined;
      const run = fields && !literal ? fieldRun(mod, d, ops, at, match) : undefined;
      if (literal) append(rewriteLiteral(literal, (from, to) => rewriteList(ops.slice(from, to), child, isGuarded)));
      else if (run)
        append({ code: initializeFields(d, run, first, ops.slice(at, run.end)), temps: run.entries.length });
      else {
        code.push(rewriteChildren(op, child));
        walkChildren(op, (list) => void (temps = Math.max(temps, used.get(list) ?? 0)));
      }
      at = literal?.next ?? run?.end ?? at + 1;
    }
    return { code, temps };
  }

  const rewrite = projectionRewriter(sought, (ops, child) => {
    const { code, temps } = rewriteList(ops, child, guarded.has(ops));
    used.set(ops, temps);
    return code;
  });
  return { body: rewrite(root), temps: used.get(root)! };
}

/** Specialize literal allocation and field definitions after layout selection. */
export function populateLiteralTables<M extends Module>(mod: M, d: LiteralTableSlots, program: ReadonlySet<number>): M {
  const match = directCallMatcher(mod);
  const maker = d.literal === undefined ? undefined : mod.functions[d.literal]?.body;
  const literal =
    maker?.length === 3 &&
    maker[0]?.op === "call" &&
    maker[1]?.op === "object.as" &&
    !maker[1].nullable &&
    maker[1].type === d.object &&
    match(maker[2], d.createWithPrototype)
      ? d.literal
      : undefined;
  if (literal === undefined && d.element === undefined) return mod;
  const types = indexPhysicalTypes(mod.types).entries;
  const setsElements = callersOf(mod, [d.element]);
  const sought = seek([], mod, { calls: [literal, d.element] });
  const pass: LiteralPass = {
    mod,
    d,
    sought,
    match,
    reader: literalReader(mod, d, types, match),
    allocates: (op) => literal !== undefined && match(op, literal),
    prototype: maker?.slice(0, 2) ?? [],
  };
  const functions = mod.functions.map((fn, index) => {
    if (!program.has(index)) return fn;
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return fn;
    const fields = setsElements(fn.body);
    if (!contains(fn.body, sought)) return fn;
    const { body, temps } = populateBody(pass, fn.body, sig.params.length + fn.locals.length, fields);
    if (!temps) return fn;
    const locals = Array.from({ length: temps }, (_, i) => ({
      name: "literalValue" + i,
      type: { kind: "anyref" as const },
    }));
    return {
      ...fn,
      body,
      locals: [
        ...fn.locals,
        ...(fields ? [{ name: "fieldTarget", type: { kind: "ref_null" as const, typeIdx: d.object } }] : []),
        ...locals,
      ],
    };
  });
  return { ...mod, functions };
}
