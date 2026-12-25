// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { callOperands } from "./call-operands.js";
import { RECORD_WIDTH } from "./compact-record-storage.js";
import { receiverPrologue } from "./receiver-helper-sites.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { constructorsPassedTo } from "./shared-constructions.js";
import { localOrigins, resolve, type Site } from "./local-origins.js";
import { literalPropertyKey } from "./literal-property-key.js";

type RecordSlots = NonNullable<NativeReceiverSlots["records"]>;
export type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;

// Unless most objects are records, a smaller one costs more to search than it saves.
const MIN_FIELDS = 3;

function target(mod: PhysicalModuleStorage<NeutralInstr>, op?: NeutralInstr) {
  return op?.op === "call" ? physicalFunctionIndex(mod, op.funcIdx) : undefined;
}

function smallConstructor(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  source: RecordSlots,
  prologue: ReturnType<typeof receiverPrologue>,
  index: number,
  everywhere: boolean,
) {
  let fn = mod.functions[index]!;
  let receiver = prologue?.(fn);
  if (!receiver) {
    // A constructor used as a value can have a forwarding entry before its receiver prologue. That of a class first
    // tests for `new`, with calls of its own, and refuses in the only `if` before it forwards.
    const entry = fn.body.slice(fn.body.findIndex((op) => op.op === "if") + 1);
    const call = entry.findIndex((op) => op.op === "call");
    if (call < 1 || !entry.slice(0, call).every((op) => op.op === "local.get")) return;
    const forwarded = target(mod, entry[call]);
    if (forwarded === undefined || !mod.functions[forwarded]) return;
    index = forwarded;
    fn = mod.functions[index]!;
    receiver = prologue?.(fn);
  }
  if (!receiver || (receiver.sloppy && !everywhere)) return;
  const saved = receiver.index;
  const keys: NeutralInstr[] = [];
  const { definition } = localOrigins(fn, (ops, i, op) => {
    if (target(mod, op) !== source.set) return;
    const base = ops[i - 4],
      owner = ops[i - 1];
    if (base?.op === "local.get" && base.index === saved && owner?.op === "local.get" && owner.index === saved)
      keys.push(ops[i - 3]!);
  });
  const distinct = new Set<number>();
  for (const input of keys) {
    const key = input.op === "global.get" ? input : resolve(definition(input));
    if (key?.op !== "global.get") return;
    if (!literalPropertyKey(mod.globals[key.index], slots.hashedString)) return;
    distinct.add(key.index);
  }
  if (distinct.size >= (everywhere ? 0 : MIN_FIELDS) && distinct.size <= RECORD_WIDTH)
    return { body: index, keys: [...distinct] };
}

/** An allocation and the global of each constructor that a call names for it, `undefined` for one no global names. */
interface Allocation {
  readonly site: Site;
  bindings: readonly (number | undefined)[];
}

/**
 * Whether at least half of the `new` sites and of the calls of shared construct functions name a constructor whose code is known. A record costs every access of an
 * ordinary object a test, and its fields are predicted from the known constructors. Octane's raytrace makes nearly all
 * its objects through one forwarding function (`Class.create()`), and records for all of them made it a quarter slower.
 * Below the half, only the large strict constructors allocate records: records for the few known sloppy ones still cost
 * raytrace 5 %.
 * (#9045) A sealed instance is no record, but the reads that may get one test for records all the same.
 */
const mostlyKnown = (
  allocations: readonly Allocation[],
  sealed: number,
  entryOf: (binding: number | undefined) => number | null | undefined,
): boolean => {
  const constructed = allocations.flatMap(({ bindings }) => bindings);
  return 2 * constructed.filter((binding) => entryOf(binding) != null).length >= constructed.length + sealed;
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
  const candidates = new Map<number, Allocation[]>();
  /** The allocations of a function that takes their constructor as its first parameter, by function. */
  const shared = new Map<number, Allocation[]>();
  for (const [index, fn] of mod.functions.entries()) {
    const writes: Site[] = [],
      initializations: Site[] = [],
      allocations: Site[] = [];
    const { definition, origin } = localOrigins(fn, (ops, i, op) => {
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
      const value = origin(ops, i - 1);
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
        bindings: [callee?.op === "global.get" ? callee.index : undefined],
      };
      sites.push(allocation);
      candidates.set(index, sites);
      if (named === undefined && base.index === 0) shared.set(index, [...(shared.get(index) ?? []), allocation]);
    }
  }
  for (const [index, bindings] of constructorsPassedTo(mod, new Set(shared.keys()), calls)) {
    for (const allocation of shared.get(index)!) allocation.bindings = bindings;
  }
  const entryOf = (binding: number | undefined) => (binding === undefined ? undefined : constructors.get(binding));
  const { recordsOnly = false, sealedAllocations = 0 } = slots;
  const everywhere = recordsOnly && mostlyKnown([...candidates.values()].flat(), sealedAllocations, entryOf);
  // The few records left would give every generic access of the program a cache.
  if (recordsOnly && !everywhere && sealedAllocations > 0) return;
  const prologue = receiverPrologue(mod, slots);
  const factory = functions.length;
  const eligible = new Map<number, number[] | undefined>();
  const constructorLayouts = new Map<number, readonly number[]>();
  const isSmall = (entry: number): boolean => {
    if (!eligible.has(entry)) {
      const layout = smallConstructor(mod, slots, source, prologue, entry, everywhere);
      eligible.set(entry, layout?.keys);
      if (layout) constructorLayouts.set(layout.body, layout.keys);
    }
    return eligible.get(entry) !== undefined;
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
      if (entries.length < bindings.length && !everywhere) continue;
      if (2 * entries.filter(isSmall).length < entries.length) continue;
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
