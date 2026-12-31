// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NATIVE_OBJECT_INITIAL_CAPACITY } from "../../../shared/contracts/ordinary-record-layout.js";
import { withBody } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { fixedStartupLayout } from "../startup/own-data-rows.js";
import { callOperands, type CallOperands } from "./call-operands.js";
import { RECORD_WIDTH } from "./compact-record-storage.js";
import { numericRecordLoops } from "./numeric-record-loops.js";
import type { NativeNumberSlots } from "./number-projection.js";
import { receiverPrologue } from "./receiver-helper-sites.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { constructorsPassedTo } from "./shared-constructions.js";
import { localOrigins, resolve, type LocalOrigins, type Site } from "./local-origins.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { rowsOf, seek, siteAt, type Sought } from "../../../wasm/physical/code-columns.js";

type RecordSlots = NonNullable<NativeReceiverSlots["records"]>;
export type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;

// Without site caches (`record-site-access.ts`) a smaller record costs more to search than it saves.
const MIN_FIELDS = 3;

function target(mod: PhysicalModuleStorage<NeutralInstr>, op?: NeutralInstr) {
  return op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
}

// What stands between the calls of an entry: arguments, and what its closure captured.
const PASSES_OPERANDS: ReadonlySet<string> = new Set(["local.get", "local.set", "record.get", "object.as"]);

/** Code that `new` runs on the object it made: a function, the write it uses, and how the function names the object. */
interface ConstructorPart {
  readonly index: number;
  readonly write: number;
  readonly isReceiver: (origin: NeutralInstr | undefined) => boolean;
}

/** How the parts of a constructor are found and what they write. */
interface ReceiverReader {
  readonly mod: PhysicalModuleStorage<NeutralInstr>;
  readonly calls: CallOperands;
  readonly source: RecordSlots;
  readonly prologue: ReturnType<typeof receiverPrologue>;
  readonly slots: NativeReceiverSlots;
  /** The calls that write a key on an object. */
  readonly writes: Sought;
}

interface ConstructorReader extends ReceiverReader {
  /** The entry of the constructor that the closure of `entry` holds in a field. */
  readonly captured: (entry: number, field: number) => number | null | undefined;
}

/** What `new` runs on its object in this class: after the construction of the parent, where the class has one. */
interface Construction {
  readonly parts: ConstructorPart[];
  readonly parent?: number;
}

/** Reads what the entry of a constructor gives the function that it calls at `body[at]`. */
function handedOn({ mod, calls, slots }: ConstructorReader, entry: number) {
  const fn = mod.functions[entry]!;
  const { origin } = localOrigins(fn);
  const argument = (at: number, index: number): NeutralInstr | undefined => {
    const count = calls.signature(calls.target(fn.body[at]))!.params.length;
    return index < count ? origin(fn.body, calls.operand(fn.body, at, count - index)) : undefined;
  };
  const isObject = (value: NeutralInstr | undefined): boolean => calls.target(value) === slots.receiver;
  return {
    /** The field of a derived class's closure that holds the parent to construct, which such a call takes before the object. */
    parent(at: number): number | undefined {
      const parent = argument(at, 0);
      return parent?.op === "record.get" && isObject(argument(at, 1)) ? parent.field : undefined;
    },
    /** Whether the object comes first, as for a class's initializer and (#9698) a body for direct calls. */
    isObjectFirst: (at: number): boolean => isObject(argument(at, 0)),
  };
}

function receiverPart({ mod, source, prologue }: ReceiverReader, index: number): ConstructorPart | undefined {
  const fn = mod.functions[index]!;
  const receiver = prologue?.(fn);
  if (!receiver) return undefined;
  const saved = fn.body[receiver.end - 2];
  return { index, write: source.set, isReceiver: (origin) => origin === saved };
}

const isFirstParameter = (origin: NeutralInstr | undefined): boolean =>
  origin?.op === "local.get" && origin.index === 0;

/**
 * What `new` runs on the object after it entered the function `entry`: a class's field initializer, then the
 * constructor's body, either of which can be missing. A constructor used as a value can have a forwarding entry before
 * the body. That of a class first tests for `new`, with calls of its own, and refuses in the only `if` before it
 * forwards. (#9145) That of a derived class forwards to its constructor or, without one, to the parent's construction,
 * and then runs the initializer. Undefined where the entry takes no object, or the parent is not known.
 */
function constructorParts(reader: ConstructorReader, entry: number): Construction | undefined {
  const { mod, calls, source, slots, captured } = reader;
  const direct = receiverPart(reader, entry);
  if (direct) return { parts: [direct] };
  const { define } = source;
  const { body } = mod.functions[entry]!;
  const handed = handedOn(reader, entry);
  const parts: ConstructorPart[] = [];
  let takesObject = false;
  let parent: number | undefined;
  for (let at = body.findIndex(({ op }) => op === "if") + 1; at < body.length; at++) {
    if (PASSES_OPERANDS.has(body[at]!.op)) continue;
    const index = calls.target(body[at]);
    if (index === undefined || !mod.functions[index]) break;
    const forwarded = receiverPart(reader, index);
    if (forwarded) return { parts: [...parts, forwarded] };
    takesObject ||= index === slots.receiver;
    const held = handed.parent(at);
    if (held !== undefined) {
      const known = captured(entry, held);
      if (known == null) return undefined;
      parent = known;
      // The constructor's `this` is what `super(…)` answers, after a test of the parent. Any other `if` counts as well.
      parts.push({ index, write: source.set, isReceiver: (origin) => origin?.op === "if" });
    }
    if (define !== undefined && mod.functions[index]!.body.some((inner) => calls.target(inner) === define))
      parts.push({ index, write: define, isReceiver: isFirstParameter });
    else if (handed.isObjectFirst(at))
      return { parts: [...parts, { index, write: source.set, isReceiver: isFirstParameter }] };
  }
  return takesObject ? { parts, parent } : undefined;
}

/** The globals of the literal keys that `part` writes on the new object, `undefined` where one is not known. */
function writtenKeys(
  { mod, calls, slots, writes }: ReceiverReader,
  part: ConstructorPart,
  minimum = 0,
  numeric?: NativeNumberSlots,
): number[] | undefined {
  const fn = mod.functions[part.index]!;
  const rows = rowsOf(fn.body, writes);
  if (rows.length < minimum) return undefined;
  const { origin } = localOrigins(fn);
  const keys: number[] = [];
  for (const row of rows) {
    const { ops, i: at, op } = siteAt(row);
    if (calls.target(op) !== part.write) continue;
    if (numeric) {
      const value = origin(ops, calls.operand(ops, at, 2));
      if (value?.op !== "integer.box" && (numeric.boxNumber === undefined || calls.target(value) !== numeric.boxNumber))
        continue;
    }
    const object = calls.operand(ops, at, 4);
    // A compact layout must account for possible writes. A lower bound counts only proven ones.
    if (object === undefined ? minimum > 0 : !part.isReceiver(origin(ops, object))) continue;
    const key = origin(ops, calls.operand(ops, at, 3));
    if (key?.op !== "global.get" || !literalPropertyKey(mod.globals[key.index], slots.hashedString)) return undefined;
    keys.push(key.index);
  }
  return keys;
}

/** A cost signal only. Writes on a receiver can outgrow a compact record even in a program
 * with no large prototype. The wide writer must still check every actual layout and prototype. */
export function hasWideReceiver(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  source: RecordSlots,
  numeric?: { fused: number; numbers: NativeNumberSlots },
): boolean {
  const prologue = receiverPrologue(mod, slots);
  if (!prologue) return false;
  const calls = callOperands(mod);
  const groups = numeric && numericRecordLoops(mod, calls, numeric.fused, numeric.numbers);
  if (groups?.length === 0) return false;
  // Either enough keys to outgrow a doubled table, or two numeric fields read together in a loop.
  const minimum = groups ? 2 : 2 * NATIVE_OBJECT_INITIAL_CAPACITY;
  const writes = seek([], mod, { calls: [source.set] });
  const reader = { mod, slots, source, prologue, writes, calls };
  for (const index of mod.functions.keys()) {
    const part = receiverPart(reader, index);
    if (!part) continue;
    const keys = writtenKeys(reader, part, minimum, numeric?.numbers);
    if (!keys || keys.length < minimum) continue;
    if (!groups) {
      if (new Set(keys).size >= minimum) return true;
    } else if (groups.some((group) => new Set(keys.filter((key) => group.has(key))).size >= minimum)) return true;
  }
  return false;
}

/**
 * The keys of the objects that the constructor `entry` makes, unless they are too few, too many or not known, and the
 * body that writes them, unless a parent's constructor writes the first of them.
 */
function smallConstructor(
  reader: ConstructorReader,
  entry: number,
  keysOf: (entry: number) => readonly number[] | undefined,
) {
  const construction = constructorParts(reader, entry);
  if (!construction) return;
  const { parts, parent } = construction;
  const written = [parent === undefined ? [] : keysOf(parent), ...parts.map((part) => writtenKeys(reader, part))];
  if (written.includes(undefined)) return;
  const keys = [...new Set(written.flatMap((each) => each!))];
  if (keys.length >= (reader.slots.recordsOnly ? 0 : MIN_FIELDS) && keys.length <= RECORD_WIDTH)
    return { body: parent === undefined ? parts.at(-1)?.index : undefined, keys };
}

/** The global whose value each field of the record made at `site` holds. */
function heldGlobals(calls: CallOperands, [ops, at]: Site, origin: LocalOrigins["origin"]) {
  const made = ops[at]!;
  const type = made.op === "record.new" ? calls.types[made.type]?.definition : undefined;
  return (field: number): number | undefined => {
    const held = type?.kind === "struct" && origin(ops, calls.operand(ops, at, type.fields.length - field));
    return held && held.op === "global.get" ? held.index : undefined;
  };
}

/** An allocation and the global of each constructor that a call names for it, `undefined` for one no global names. */
interface Allocation {
  readonly site: Site;
  bindings: readonly (number | undefined)[];
}

/**
 * (#9045) Whether at least half of the objects a program makes with `new` come from a known constructor that has no
 * struct. A sealed instance is no record, but the reads that may get one test for records all the same.
 */
const mostlyRecords = (
  allocations: readonly Allocation[],
  sealed: number,
  entryOf: (binding: number | undefined) => number | null | undefined,
): boolean => {
  const constructed = allocations.flatMap(({ bindings }) => bindings);
  return 2 * constructed.filter((binding) => entryOf(binding) != null).length >= constructed.length + sealed;
};

/**
 * What a program's functions say of its constructors and of the objects made with them, collected together. The global
 * of a constructor can have an undefined placeholder before its single initialization.
 */
function constructionSites(
  mod: PhysicalModuleStorage<NeutralInstr>,
  calls: CallOperands,
  slots: NativeReceiverSlots,
  source: RecordSlots,
  getter: number,
  fused: number,
) {
  /** The functions that read several properties, and those that replace a record. */
  const readers = new Set<number>();
  const replacements = new Set<number>();
  /** The entry of the only constructor that a global holds, or `null`. */
  const constructors = new Map<number, number | null>();
  /** The function that registers a constructor, by the constructor's entry. */
  const registered = new Map<number, number>();
  const captures = new Map<number, (field: number) => number | undefined>();
  const candidates = new Map<number, Allocation[]>();
  /** The global of the constructor whose `prototype` a global keeps, and the allocations with such a prototype. */
  const keptPrototypes = new Map<number, number>();
  const withKept: { readonly index: number; readonly site: Site; readonly home: number }[] = [];
  /** The allocations of a function that takes their constructor as its first parameter, by function. */
  const shared = new Map<number, Allocation[]>();
  const add = (all: Map<number, Allocation[]>, index: number, allocation: Allocation): void =>
    void all.set(index, [...(all.get(index) ?? []), allocation]);
  const seenRead = new WeakSet<NeutralInstr[]>();
  const sought = seek(["global.set"], mod, {
    calls: [...source.initFunctions, source.create, source.replace, fused],
  });
  const isCallOf = (op: NeutralInstr | undefined, index: number): boolean => op?.op === "call" && op.funcIdx === index;
  /** The value whose `prototype` the call at the site reads. */
  const prototypeOwner = ([ops, at]: Site): NeutralInstr | undefined => {
    const key = ops[at - 2];
    const isRead = target(mod, ops[at]) === getter || isCallOf(ops[at], fused);
    return isRead && key?.op === "global.get" && key.index === source.prototypeKey ? ops[at - 3] : undefined;
  };
  for (const [index, fn] of mod.functions.entries()) {
    const writes: Site[] = [],
      initializations: Site[] = [],
      allocations: Site[] = [];
    for (const row of rowsOf(fn.body, sought)) {
      const { ops, i, op } = siteAt(row);
      if (op.op === "global.set") writes.push([ops, i]);
      const callee = target(mod, op);
      if (callee !== undefined && source.initFunctions.includes(callee)) initializations.push([ops, i]);
      if (callee === source.create) allocations.push([ops, i]);
      if (source.replace !== undefined && callee === source.replace) replacements.add(index);
      if (isCallOf(op, fused)) {
        // Number projections and local copies can separate reads of the same record.
        if (seenRead.has(ops)) readers.add(index);
        else seenRead.add(ops);
      }
    }
    if (!writes.length && !allocations.length) continue;
    const { definition, origin, originSite } = localOrigins(fn);
    const initialized = new Set(initializations.map(([ops, i]) => origin(ops, calls.firstOperand(ops, i))));
    for (const [ops, i] of writes) {
      const write = ops[i]!;
      if (write.op !== "global.set") continue;
      const made = originSite(ops, i - 1);
      const value = resolve(made);
      const owner = made && prototypeOwner(made) && origin(made[0], made[1] - 3);
      if (owner?.op === "global.get") keptPrototypes.set(write.index, owner.index);
      if (value?.op === "call") {
        const body = mod.functions[target(mod, value)!]!.body,
          first = body[0];
        if (body.length === 1 && first?.op === "global.get" && first.index === source.undefinedGlobal) continue;
      }
      // The allocation knows its lifted entry regardless of capture count,
      // receiver storage or an extra private tag emitted for direct calls.
      const closure = value?.op === "record.new" && initialized.has(value) && value.sourceClosure;
      const entry = closure && !constructors.has(write.index) ? physicalFunctionIndex(mod, closure.target) : null;
      constructors.set(write.index, entry);
      if (entry === null) continue;
      registered.set(entry, index);
      captures.set(entry, heldGlobals(calls, made!, origin));
    }
    for (const site of allocations) {
      const [ops, i] = site;
      const prototype = resolve(originSite(ops, i - 1));
      if (prototype?.op === "if") {
        const home = origin(prototype.then, prototype.then.length - 1);
        if (home?.op === "global.get") withKept.push({ index, site, home: home.index });
        continue;
      }
      const read = definition(ops[i - 1]);
      const base = read && prototypeOwner(read);
      const receiver = read?.[0][read[1] - 1];
      if (base?.op !== "local.get" || receiver?.op !== "local.get" || base.index !== receiver.index) continue;
      const named = definition(base),
        callee = resolve(named);
      if (callee?.op !== "global.get" && !slots.recordsOnly) continue;
      const allocation: Allocation = { site, bindings: [callee?.op === "global.get" ? callee.index : undefined] };
      add(candidates, index, allocation);
      if (named === undefined && base.index === 0) add(shared, index, allocation);
    }
  }
  for (const { index, site, home } of withKept) {
    const binding = keptPrototypes.get(home);
    if (binding !== undefined) add(candidates, index, { site, bindings: [binding] });
  }
  for (const [index, bindings] of constructorsPassedTo(mod, new Set(shared.keys()), calls)) {
    for (const allocation of shared.get(index)!) allocation.bindings = bindings;
  }
  return { readers, replacements, constructors, registered, captures, candidates };
}

export function specializeRecordAllocations(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  source: RecordSlots,
  getter: number,
  fused: number,
  functions: WasmFunction<NeutralInstr>[],
  creator: WasmFunction<NeutralInstr>,
  children: Children,
) {
  const calls = callOperands(mod);
  const fixed = fixedStartupLayout(mod);
  const { readers, replacements, constructors, registered, captures, candidates } = constructionSites(
    mod,
    calls,
    slots,
    source,
    getter,
    fused,
  );
  const entryOf = (binding: number | undefined) => (binding === undefined ? undefined : constructors.get(binding));
  const { recordsOnly, sealedAllocations = 0 } = slots;
  // The few records left would give every generic access of the program a cache.
  const isWorthRecords = () => mostlyRecords([...candidates.values()].flat(), sealedAllocations, entryOf);
  if (recordsOnly && sealedAllocations > 0 && !isWorthRecords()) return;
  const reader: ConstructorReader = {
    writes: seek([], mod, { calls: [source.set, source.define] }),
    mod,
    calls,
    source,
    prologue: receiverPrologue(mod, slots),
    slots,
    captured: (entry, field) => entryOf(captures.get(entry)?.(field)),
  };
  const factory = functions.length;
  const eligible = new Map<number, number[] | undefined>();
  const constructorLayouts = new Map<number, readonly number[]>();
  const keysOf = (entry: number): readonly number[] | undefined => {
    if (!eligible.has(entry)) {
      eligible.set(entry, undefined);
      const layout = smallConstructor(reader, entry, keysOf);
      eligible.set(entry, layout?.keys);
      if (layout?.body !== undefined) constructorLayouts.set(layout.body, layout.keys);
    }
    return eligible.get(entry);
  };
  const callers = new Set<number>();
  for (const [index, sites] of candidates) {
    const selected = new WeakMap<NeutralInstr[], Set<number>>();
    let matched = false;
    for (const {
      site: [ops, i],
      bindings,
    } of sites) {
      // Without a known constructor nothing speaks against a record: a wide object leaves it at the first key too many.
      const entries = bindings.map(entryOf).filter((entry) => entry != null);
      if (entries.length < bindings.length && !slots.recordsOnly) continue;
      if (2 * entries.filter(keysOf).length < entries.length) continue;
      // Preserve ordinary allocation at a constructor's registration site
      // when the scanner can bind its fixed startup row. Other callers of
      // that constructor remain eligible for compact records.
      if (fixed && entries.length === 1 && registered.get(entries[0]!) === index && fixed(keysOf(entries[0]!)!))
        continue;
      const offsets = selected.get(ops) ?? new Set<number>();
      selected.set(ops, offsets.add(i));
      matched = true;
    }
    if (!matched || functions[index] !== mod.functions[index]) continue;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    function redirect(ops: NeutralInstr[]): NeutralInstr[] {
      const cached = memo.get(ops);
      if (cached) return cached;
      const offsets = selected.get(ops);
      const out = ops.map(
        (op, i): NeutralInstr => (offsets?.has(i) ? { op: "call", funcIdx: factory } : children(op, redirect)),
      );
      memo.set(ops, out);
      return out;
    }
    const fn = functions[index]!;
    functions[index] = withBody(fn, redirect(fn.body));
    callers.add(index);
  }
  if (!callers.size) return;
  const layouts = [...eligible.values()].filter((keys) => keys !== undefined);
  // Unknown constructors alone can benefit. If every resolved one failed, avoid caches at every named read.
  if (eligible.size && !layouts.length) return;
  // Without a fresh literal initializer, single-field layouts do not pay for the record helpers.
  if (source.fresh === undefined && !layouts.some((keys) => keys.length >= 2)) return;
  functions.push({ ...creator, name: "__create_compact_record", exported: false });
  return { readers, replacements, callers, eligible, constructorLayouts, factory, layouts };
}
