// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { RECORD_WIDTH } from "./compact-record-storage.js";
import { receiverPrologue } from "./receiver-helper-sites.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { literalPropertyKey } from "./literal-property-key.js";

type Site = readonly [NeutralInstr[], number];
type RecordSlots = NonNullable<NativeReceiverSlots["records"]>;
export type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;

// Unless most objects are records, a smaller one costs more to search than it saves.
const MIN_FIELDS = 3;

// This pass only predicts the allocation cost. None of these observations can
// discharge a JS guard, even for a binding with one syntactic assignment.
function inspect(body: NeutralInstr[], visit: (op: NeutralInstr, ops: NeutralInstr[], i: number) => void) {
  const definitions = new Map<number, Site | null>();
  const seen = new WeakSet<NeutralInstr[]>();
  function scan(ops: NeutralInstr[]): void {
    if (seen.has(ops)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "local.set" || op.op === "local.tee")
        definitions.set(op.index, definitions.has(op.index) ? null : [ops, i - 1]);
      visit(op, ops, i);
      walkChildren(op, scan);
    }
  }
  scan(body);
  return (op: NeutralInstr | undefined) => (op?.op === "local.get" ? definitions.get(op.index) : undefined);
}

function resolve(site: Site | null | undefined) {
  return site && site[0][site[1]];
}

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
    // A constructor used as a value can have a forwarding entry before its receiver prologue.
    const call = fn.body.findIndex((op) => op.op === "call");
    if (call < 1 || !fn.body.slice(0, call).every((op) => op.op === "local.get")) return;
    const forwarded = target(mod, fn.body[call]);
    if (forwarded === undefined || !mod.functions[forwarded]) return;
    index = forwarded;
    fn = mod.functions[index]!;
    receiver = prologue?.(fn);
  }
  if (!receiver || (receiver.sloppy && !everywhere)) return;
  const saved = receiver.index;
  const keys: NeutralInstr[] = [];
  const definition = inspect(fn.body, (op, ops, i) => {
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

type Allocation = { readonly site: Site; readonly binding: number | undefined };

/**
 * Whether at least half of the `new` sites name a constructor whose code is known. A record costs every access of an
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
): boolean => 2 * allocations.filter(({ binding }) => entryOf(binding) != null).length >= allocations.length + sealed;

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
  const readers = new Set<number>();
  const replacements = new Set<number>();
  const constructors = new Map<number, number | null>();
  const candidates = new Map<number, Allocation[]>();
  for (const [index, fn] of mod.functions.entries()) {
    const writes: Site[] = [],
      allocations: Site[] = [];
    const definition = inspect(fn.body, (op, ops, i) => {
      if (op.op === "global.set") writes.push([ops, i]);
      const callee = target(mod, op);
      if (callee === source.create) allocations.push([ops, i]);
      if (source.replace !== undefined && callee === source.replace) replacements.add(index);
      if (op.op === "call" && op.funcIdx === fused) {
        const previous = ops[i - 5];
        if (previous?.op === "call" && previous.funcIdx === fused) readers.add(index);
      }
    });
    for (const [ops, i] of writes) {
      const write = ops[i]!,
        value = ops[i - 1];
      if (write.op !== "global.set") continue;
      const origin = resolve(definition(value));
      if (origin?.op === "call") {
        const body = mod.functions[target(mod, origin)!]!.body,
          first = body[0];
        if (body.length === 1 && first?.op === "global.get" && first.index === source.undefinedGlobal) continue;
      }
      // The allocation knows its lifted entry regardless of capture count,
      // receiver storage or an extra private tag emitted for direct calls.
      const closure = origin?.op === "record.new" && origin.sourceClosure;
      const initializer = target(mod, ops[i - 2]);
      const entry =
        closure &&
        !constructors.has(write.index) &&
        initializer !== undefined &&
        source.initFunctions.includes(initializer)
          ? physicalFunctionIndex(mod, closure.target)
          : null;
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
      const callee = resolve(definition(base));
      if (callee?.op !== "global.get" && !slots.recordsOnly) continue;
      const sites = candidates.get(index) ?? [];
      sites.push({ site: [ops, i], binding: callee?.op === "global.get" ? callee.index : undefined });
      candidates.set(index, sites);
    }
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
  const callers = new Set<number>();
  for (const [index, sites] of candidates) {
    const selected = new WeakMap<NeutralInstr[], Set<number>>();
    let matched = false;
    for (const {
      site: [ops, i],
      binding,
    } of sites) {
      // Without a known constructor nothing speaks against a record: a wide object leaves it at the first key too many.
      const entry = entryOf(binding);
      if (entry == null && !everywhere) continue;
      if (entry != null) {
        if (!eligible.has(entry)) {
          const layout = smallConstructor(mod, slots, source, prologue, entry, everywhere);
          eligible.set(entry, layout?.keys);
          if (layout) constructorLayouts.set(layout.body, layout.keys);
        }
        if (!eligible.get(entry)) continue;
      }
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
