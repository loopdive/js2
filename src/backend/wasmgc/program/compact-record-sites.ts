// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { callOperands, type CallOperands } from "./call-operands.js";
import { RECORD_WIDTH } from "./compact-record-storage.js";
import { receiverPrologue } from "./receiver-helper-sites.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { constructorsPassedTo, type NamedConstructor, namedGlobal } from "./shared-constructions.js";
import { localOrigins, resolve, type LocalOrigins, type Site } from "./local-origins.js";
import { literalPropertyKey } from "./literal-property-key.js";

type RecordSlots = NonNullable<NativeReceiverSlots["records"]>;
export type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;

// Unless most objects are records, a smaller one costs more to search than it saves.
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
  readonly sloppy?: boolean;
}

/** How the parts of a constructor are found and what they write. */
interface ConstructorReader {
  readonly mod: PhysicalModuleStorage<NeutralInstr>;
  readonly calls: CallOperands;
  readonly source: RecordSlots;
  readonly prologue: ReturnType<typeof receiverPrologue>;
  readonly slots: NativeReceiverSlots;
  /** The entry of the constructor that the closure of `entry` holds in a field. */
  readonly captured: (entry: number, field: number) => number | null | undefined;
}

/** What `new` runs on its object in this class: after the construction of the parent, where the class has one. */
interface Construction {
  readonly parts: ConstructorPart[];
  readonly parent?: number;
}

/**
 * Reads the entry of a derived class: the field of its closure that holds the parent which the call at `body[at]`
 * constructs. Such a call takes the parent and then the object.
 */
function constructedParents({ mod, calls, slots }: ConstructorReader, entry: number) {
  const fn = mod.functions[entry]!;
  const { origin } = localOrigins(fn, () => {});
  return (at: number): number | undefined => {
    const count = calls.signature(calls.target(fn.body[at]))!.params.length;
    if (count < 2) return undefined;
    const [parent, object] = [count, count - 1].map((fromEnd) => origin(fn.body, calls.operand(fn.body, at, fromEnd)));
    return parent?.op === "record.get" && calls.target(object) === slots.receiver ? parent.field : undefined;
  };
}

/**
 * What `new` runs on the object after it entered the function `entry`: a class's field initializer, then the
 * constructor's body, either of which can be missing. A constructor used as a value can have a forwarding entry before
 * the body. That of a class first tests for `new`, with calls of its own, and refuses in the only `if` before it
 * forwards. (#9145) That of a derived class forwards to its constructor or, without one, to the parent's construction,
 * and then runs the initializer. Undefined where the entry takes no object, or the parent is not known.
 */
function constructorParts(reader: ConstructorReader, entry: number): Construction | undefined {
  const { mod, calls, source, slots, prologue, captured } = reader;
  const bodyAt = (index: number): ConstructorPart | undefined => {
    const fn = mod.functions[index]!;
    const receiver = prologue?.(fn);
    if (!receiver) return undefined;
    const saved = fn.body[receiver.end - 2];
    return { index, write: source.set, isReceiver: (origin) => origin === saved, sloppy: receiver.sloppy };
  };
  const direct = bodyAt(entry);
  if (direct) return { parts: [direct] };
  const { define } = source;
  const { body } = mod.functions[entry]!;
  const parentAt = constructedParents(reader, entry);
  const parts: ConstructorPart[] = [];
  let takesObject = false;
  let parent: number | undefined;
  for (let at = body.findIndex(({ op }) => op === "if") + 1; at < body.length; at++) {
    if (PASSES_OPERANDS.has(body[at]!.op)) continue;
    const index = calls.target(body[at]);
    if (index === undefined || !mod.functions[index]) break;
    const forwarded = bodyAt(index);
    if (forwarded) return { parts: [...parts, forwarded] };
    takesObject ||= index === slots.receiver;
    const held = parentAt(at);
    if (held !== undefined) {
      const known = captured(entry, held);
      if (known == null) return undefined;
      parent = known;
      // The constructor's `this` is what `super(…)` answers, after a test of the parent. Any other `if` counts as well.
      parts.push({ index, write: source.set, isReceiver: (origin) => origin?.op === "if" });
    }
    // An initializer takes the object as its first parameter.
    if (define !== undefined && mod.functions[index]!.body.some((inner) => calls.target(inner) === define))
      parts.push({ index, write: define, isReceiver: (origin) => origin?.op === "local.get" && origin.index === 0 });
  }
  return takesObject ? { parts, parent } : undefined;
}

/** The globals of the literal keys that `part` writes on the new object, `undefined` where one is not known. */
function writtenKeys({ mod, calls, slots }: ConstructorReader, part: ConstructorPart): number[] | undefined {
  const writes: Site[] = [];
  const { origin } = localOrigins(mod.functions[part.index]!, (ops, i, op) => {
    if (calls.target(op) === part.write) writes.push([ops, i]);
  });
  const keys: number[] = [];
  for (const [ops, at] of writes) {
    const object = calls.operand(ops, at, 4);
    if (object !== undefined && !part.isReceiver(origin(ops, object))) continue;
    const key = origin(ops, calls.operand(ops, at, 3));
    if (key?.op !== "global.get" || !literalPropertyKey(mod.globals[key.index], slots.hashedString)) return undefined;
    keys.push(key.index);
  }
  return keys;
}

/**
 * The keys of the objects that the constructor `entry` makes, unless they are too few, too many or not known, and the
 * body that writes them, unless a parent's constructor writes the first of them.
 */
function smallConstructor(
  reader: ConstructorReader,
  entry: number,
  everywhere: boolean,
  keysOf: (entry: number) => readonly number[] | undefined,
) {
  const construction = constructorParts(reader, entry);
  if (!construction) return;
  const { parts, parent } = construction;
  if (parts.some(({ sloppy }) => sloppy) && !everywhere) return;
  const written = [parent === undefined ? [] : keysOf(parent), ...parts.map((part) => writtenKeys(reader, part))];
  if (written.includes(undefined)) return;
  const keys = [...new Set(written.flatMap((each) => each!))];
  if (keys.length >= (everywhere ? 0 : MIN_FIELDS) && keys.length <= RECORD_WIDTH)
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

/** An allocation and each constructor that a call names for it. */
interface Allocation {
  readonly site: Site;
  constructors: readonly NamedConstructor[];
}

/**
 * Whether at least half of the `new` sites and of the calls of shared construct functions name a constructor whose code
 * is known. A record costs every access of an ordinary object a test, and its fields are predicted from the known
 * constructors. Octane's raytrace makes nearly all its objects through one forwarding function (`Class.create()`), and
 * records for all of them made it a quarter slower.
 * Below the half, only the large strict constructors allocate records: records for the few known sloppy ones still cost
 * raytrace 5 %.
 * (#9362) Only the program's own code counts. The realm's functions make objects of constructors they are passed, so the
 * timers or promises that a program links would outvote its constructors.
 * (#9045) A sealed instance is no record, but the reads that may get one test for records all the same.
 */
const mostlyKnown = (
  allocations: readonly Allocation[],
  { ownFunctions, sealedAllocations = 0 }: NativeReceiverSlots,
  entryOf: (binding: number | undefined) => number | null | undefined,
): boolean => {
  const constructed = allocations
    .flatMap(({ constructors }) => constructors)
    .filter(({ namedIn }) => ownFunctions?.has(namedIn) !== false);
  const known = constructed.filter(({ binding }) => entryOf(binding) != null);
  return 2 * known.length >= constructed.length + sealedAllocations;
};

// Collect the source closure registrations and allocations together. A closure
// global can have an undefined placeholder before its single initialization.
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
  const readers = new Set<number>();
  const replacements = new Set<number>();
  const constructors = new Map<number, number | null>();
  const captures = new Map<number, (field: number) => number | undefined>();
  const candidates = new Map<number, Allocation[]>();
  /** The allocations of a function that takes their constructor as its first parameter, by function. */
  const shared = new Map<number, Allocation[]>();
  for (const [index, fn] of mod.functions.entries()) {
    const writes: Site[] = [],
      initializations: Site[] = [],
      allocations: Site[] = [];
    const { definition, origin, originSite } = localOrigins(fn, (ops, i, op) => {
      if (op.op === "global.set") writes.push([ops, i]);
      const callee = target(mod, op);
      if (callee !== undefined && source.initFunctions.includes(callee)) initializations.push([ops, i]);
      if (callee === source.create) allocations.push([ops, i]);
      if (source.replace !== undefined && callee === source.replace) replacements.add(index);
      if (op.op === "call" && op.funcIdx === fused) {
        const previous = ops[i - 5];
        if (previous?.op === "call" && previous.funcIdx === fused) readers.add(index);
      }
    });
    const initialized = new Set(initializations.map(([ops, i]) => origin(ops, calls.firstOperand(ops, i))));
    for (const [ops, i] of writes) {
      const write = ops[i]!;
      if (write.op !== "global.set") continue;
      const made = originSite(ops, i - 1);
      const value = resolve(made);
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
      if (entry != null) captures.set(entry, heldGlobals(calls, made!, origin));
    }
    for (const [ops, i] of allocations) {
      const site = definition(ops[i - 1]);
      if (!site) continue;
      const [a, k] = site,
        base = a[k - 3],
        key = a[k - 2],
        owner = a[k - 1];
      if (
        target(mod, a[k]) !== getter ||
        key?.op !== "global.get" ||
        key.index !== source.prototypeKey ||
        base?.op !== "local.get" ||
        owner?.op !== "local.get" ||
        base.index !== owner.index
      )
        continue;
      const named = definition(base),
        callee = resolve(named);
      if (callee?.op !== "global.get" && !slots.recordsOnly) continue;
      const sites = candidates.get(index) ?? [];
      const allocation: Allocation = {
        site: [ops, i],
        constructors: [{ binding: namedGlobal(callee), namedIn: index }],
      };
      sites.push(allocation);
      candidates.set(index, sites);
      if (named === undefined && base.index === 0) shared.set(index, [...(shared.get(index) ?? []), allocation]);
    }
  }
  for (const [index, constructors] of constructorsPassedTo(mod, new Set(shared.keys()), calls)) {
    for (const allocation of shared.get(index)!) allocation.constructors = constructors;
  }
  const entryOf = (binding: number | undefined) => (binding === undefined ? undefined : constructors.get(binding));
  const { recordsOnly = false, sealedAllocations = 0 } = slots;
  const everywhere = recordsOnly && mostlyKnown([...candidates.values()].flat(), slots, entryOf);
  // The few records left would give every generic access of the program a cache.
  if (recordsOnly && !everywhere && sealedAllocations > 0) return;
  const reader: ConstructorReader = {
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
      const layout = smallConstructor(reader, entry, everywhere, keysOf);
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
      constructors: named,
    } of sites) {
      // Without a known constructor nothing speaks against a record: a wide object leaves it at the first key too many.
      const entries = named.map(({ binding }) => entryOf(binding)).filter((entry) => entry != null);
      if (entries.length < named.length && !everywhere) continue;
      if (2 * entries.filter(keysOf).length < entries.length) continue;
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
    functions[index] = { ...fn, body: redirect(fn.body) };
    callers.add(index);
  }
  if (!callers.size) return;
  functions.push({ ...creator, name: "__create_compact_record", exported: false });
  return {
    readers,
    replacements,
    callers,
    eligible,
    constructorLayouts,
    factory,
    layouts: [...eligible.values()].filter((keys) => keys !== undefined),
  };
}
