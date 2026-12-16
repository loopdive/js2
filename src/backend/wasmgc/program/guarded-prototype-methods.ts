// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { Instr } from "../../../wasm/model/instructions.js";
import type { InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { canonicalTypes } from "./canonical-gc-types.js";

type Resources = NonNullable<InvocationContextSlots["sourceMethods"]>;
type Allocation = Extract<Instr, { op: "struct.new" }>;

interface Carrier {
  readonly type: number;
  readonly field: number;
}
type MethodTarget = Resources["targets"][number];

/** Context lifting preserves the identity of closure allocations and calls. Collect
 * the exact sites during planning, including shared instruction sequences. */
export function guardedEntrySites(resources: Resources) {
  const allocations = new Map<string, Allocation | null>();
  const uses = new Map<string, Set<Extract<Instr, { op: "call" }>>>();
  function inspect(op: Instr) {
    if (op.op === "struct.new" && op.sourceClosure?.method) {
      const id = op.sourceClosure.method;
      const previous = allocations.get(id);
      // A repeated visit to one site is harmless. Two distinct sites retire the hint.
      allocations.set(id, previous === undefined || previous === op ? op : null);
    }
    if (op.op === "call" && op.prototypeMethod) {
      const sites = uses.get(op.prototypeMethod) ?? new Set();
      sites.add(op);
      uses.set(op.prototypeMethod, sites);
    }
  }
  return { resources, allocations, uses, inspect };
}

/** Only the closed GC projection reaches here, after the three ambient invocation slots have become explicit.
 * A private immutable tag identifies the lifted code. No JavaScript closure or receiver is rooted by a cache. */
export function guardSourceEntries<M extends PhysicalModuleStorage>(
  mod: M,
  { resources, allocations, uses }: ReturnType<typeof guardedEntrySites>,
  masks: readonly number[],
): M {
  if (!allocations.size || !uses.size) return mod;
  const targets = new Map(resources.targets.map((t) => [physicalFunctionIndex(mod, t.handle), t]));
  const dispatchers = new Map(resources.dispatchers.map((t) => [physicalFunctionIndex(mod, t.handle), t]));
  const entries = indexPhysicalTypes(mod.types).entries;
  const types = [...mod.types],
    functions = [...mod.functions];
  const tagged = new Map<number, Carrier>();
  const replacements = new Map<Instr, Instr[]>();
  let nextType = entries.length;
  for (const [id, allocation] of allocations) {
    const sites = uses.get(id);
    if (!sites || !allocation) continue;
    const hint = allocation.sourceClosure!;
    const index = physicalFunctionIndex(mod, hint.target);
    const target = targets.get(index);
    if (!target || target.allocation !== allocation.typeIdx) continue;
    const td = entries[target.allocation]!.definition;
    const base = td.kind === "sub" ? td.type : td;
    if (base.kind !== "struct" || (td.kind === "sub" ? td.final : base.final || base.superTypeIdx === undefined))
      continue;
    const fd = entries[mod.functions[index]!.typeIdx]!.definition;
    const sig = fd.kind === "sub" ? fd.type : fd;
    if (sig.kind !== "func" || sig.results.length !== 1 || sig.results[0]!.kind !== "anyref") continue;
    const self = sig.params[0];
    if ((self?.kind !== "ref" && self?.kind !== "ref_null") || self.typeIdx !== target.self) continue;
    const mask = masks[index]!;
    const hidden = [...(mask & 1 ? ["anyref"] : []), ...(mask & 2 ? ["i32"] : []), ...(mask & 4 ? ["anyref"] : [])];
    if (
      sig.params.length !== 1 + target.arity + hidden.length ||
      sig.params.slice(1, 1 + target.arity).some((t) => t.kind !== "anyref") ||
      hidden.some((kind, i) => sig.params[1 + target.arity + i]!.kind !== kind)
    )
      continue;
    const special = new Map<number, number>();
    for (const site of sites) {
      const dispatcher = dispatchers.get(physicalFunctionIndex(mod, site.funcIdx));
      if (!dispatcher || dispatcher.arity > target.arity) continue;
      const fallback = entries[mod.functions[physicalFunctionIndex(mod, site.funcIdx)]!.typeIdx]!.definition;
      const abi = fallback.kind === "sub" ? fallback.type : fallback;
      if (
        abi.kind !== "func" ||
        abi.params.length !== dispatcher.arity + 2 ||
        abi.params.some((p) => p.kind !== "anyref") ||
        abi.results.length !== 1 ||
        abi.results[0]!.kind !== "anyref"
      )
        continue;
      let carrier = tagged.get(target.allocation);
      if (!carrier) {
        carrier = { type: nextType++, field: base.fields.length };
        types.push({
          kind: "sub",
          name: "__method_tag",
          superType: target.allocation,
          final: true,
          type: {
            kind: "struct",
            name: "__method_tag",
            fields: [...base.fields, { name: "__method", type: { kind: "i32" }, mutable: false }],
          },
        });
        tagged.set(target.allocation, carrier);
      }
      let wrapper = special.get(dispatcher.arity);
      if (wrapper === undefined) {
        const { arity } = dispatcher;
        wrapper = functions.length;
        functions.push(
          methodWrapper(
            target,
            index,
            mask,
            carrier,
            arity,
            site.funcIdx,
            mod.functions[physicalFunctionIndex(mod, site.funcIdx)]!.typeIdx,
            resources.undefinedGlobal,
          ),
        );
        special.set(arity, wrapper);
      }
      replacements.set(site, [{ ...site, funcIdx: wrapper }]);
      replacements.set(allocation, [
        { op: "i32.const", value: index },
        { ...allocation, typeIdx: carrier.type },
      ]);
    }
  }
  if (!replacements.size) return mod;
  // Canonicalized Wasm types can coincide even when their symbolic handles differ. No foreign carrier may
  // impersonate an emitted tag. All selected allocations with the same parent share one tag layout.
  const ids = canonicalTypes(types, new Map(), { id: 0 });
  const originals = new Set(ids.slice(0, entries.length));
  if (ids.slice(entries.length).some((id) => originals.has(id))) return mod;
  const cache = new WeakMap<Instr[], Instr[]>();
  function rewrite(ops: Instr[]): Instr[] {
    const previous = cache.get(ops);
    if (previous) return previous;
    const out: Instr[] = [];
    cache.set(ops, out);
    for (const op of ops) {
      const replacement = replacements.get(op);
      if (replacement) {
        out.push(...replacement);
        continue;
      }
      if (op.op === "if") out.push({ ...op, then: rewrite(op.then), ...(op.else && { else: rewrite(op.else) }) });
      else if (op.op === "block" || op.op === "loop" || op.op === "try_table")
        out.push({ ...op, body: rewrite(op.body) });
      else if (op.op === "try")
        out.push({
          ...op,
          body: rewrite(op.body),
          catches: op.catches.map((c) => ({ ...c, body: rewrite(c.body) })),
          ...(op.catchAll && { catchAll: rewrite(op.catchAll) }),
        });
      else out.push(op);
    }
    return out;
  }
  return {
    ...mod,
    types,
    functions: functions.map((fn, i) => (i < mod.functions.length ? { ...fn, body: rewrite(fn.body) } : fn)),
  };
}

/** The fast branch uses the same closure environment, this, actual argument count and omitted
 * values as the value-only arm of the native dispatcher. Extra or converted operands stay generic. */
function methodWrapper(
  target: MethodTarget,
  index: number,
  mask: number,
  carrier: Carrier,
  arity: number,
  dispatcher: number,
  typeIdx: number,
  undefinedGlobal: number,
): WasmFunction {
  const get = (l: number): Instr => ({ op: "local.get", index: l });
  const fast: Instr[] = [get(1), { op: "ref.cast", typeIdx: target.self }];
  for (let i = 0; i < target.arity; i++)
    fast.push(i < arity ? get(i + 2) : { op: "global.get", index: undefinedGlobal });

  if (mask & 1) fast.push(get(0));
  if (mask & 2) fast.push({ op: "i32.const", value: arity });
  if (mask & 4) fast.push({ op: "ref.null.eq" });
  fast.push({ op: "call", funcIdx: target.handle }, { op: "return" });
  return {
    name: "__guarded_method_" + index + "_" + arity,
    typeIdx,
    exported: false,
    locals: [],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          get(1),
          { op: "ref.test", typeIdx: carrier.type },
          { op: "i32.eqz" },
          { op: "br_if", depth: 0 },
          get(1),
          { op: "ref.cast", typeIdx: carrier.type },
          { op: "struct.get", typeIdx: carrier.type, fieldIdx: carrier.field },
          { op: "i32.const", value: index },
          { op: "i32.ne" },
          { op: "br_if", depth: 0 },
          ...fast,
        ],
      },
      ...Array.from({ length: arity + 2 }, (_, i) => get(i)),
      { op: "call", funcIdx: dispatcher },
    ],
  };
}
