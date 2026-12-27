// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots } from "../../../wasm/model/module-records.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { guardedEntrySites } from "./guarded-prototype-methods.js";
import type { CallTargetPlan } from "./call-target-profile.js";
import { contextCarriers, extendInvocationFamilies } from "./invocation-families.js";
import { PUBLISHED, publishedCalls } from "./published-arguments.js";
import { consumesArguments, incomingContext, invocationExpression, usesAfterCall } from "./invocation-scope.js";
import { TYPED_BLOCKS } from "./retype-module.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";

const EXPOSURES = seek(["function.value", "global.get"]);
/** What can use the context, reach another function or say something about a source method. */
const INSPECTED = seek([
  "call",
  "return_call",
  "function.call",
  "function.tail_call",
  "call_indirect",
  ...TYPED_BLOCKS,
  "function.value",
  "global.get",
  "global.set",
  "record.new",
]);

export function planInvocationContext(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: InvocationContextSlots,
  profile?: CallTargetPlan,
) {
  // A different native exception can leave a dispatcher without its restoration.
  if (mod.tags.length !== 1) return;
  const entries = indexPhysicalTypes(mod.types).entries;
  if (
    entries.some(
      ({ definition: t }) => t.kind === "sub" && t.type.kind === "func" && (!t.final || t.superType !== null),
    )
  )
    return;
  const identities = canonicalTypes(mod.types, new Map(), { id: 0 });
  const n = mod.functions.length,
    family = (t: number) => n + identities[t]!;
  const target = (i: NeutralInstr) => {
    if (i.op === "call" || i.op === "return_call") return physicalFunctionIndex(mod, i.funcIdx);
    if (i.op === "function.call" || i.op === "function.tail_call") return family(i.type);
    if (i.op === "call_indirect") return family(i.typeIdx);
    return -1;
  };
  const callers = Array.from({ length: n + entries.length }, () => new Map<number, number>());
  const edge = (from: number, to: number, mask: number) => callers[from]!.set(to, (callers[from]!.get(to) ?? 0) | mask);
  const used = callers.map(() => 0),
    local = used.slice(),
    directUsers = new Set<number>(),
    address = new Set<number>();
  const addr = (t: number) => address.add(physicalFunctionIndex(mod, t));
  mod.declaredFuncRefs.forEach(addr);
  for (const elem of mod.elements) elem.funcIndices.forEach(addr);
  const scoped = new Set(slots.adapters.map((h) => physicalFunctionIndex(mod, h)));
  const consumers = new Set(
    (slots.argumentHelpers ?? [])
      .map((h) => physicalFunctionIndex(mod, h))
      .filter((f) => consumesArguments(mod.functions[f]!.body, slots.globals)),
  );
  const extrasReaders = new Set((slots.extrasReaders ?? []).map((h) => physicalFunctionIndex(mod, h)));
  const ownedBodies = new Map<number, NeutralInstr[]>();
  let privateMask = 7;
  const entrySites = slots.sourceMethods && guardedEntrySites(slots.sourceMethods, profile);
  const immutableSignatures = new Set(mod.tags.map((t) => t.typeIdx));
  for (const g of mod.globals)
    for (const row of rowsOf(g.init, EXPOSURES)) {
      const { op: i } = siteAt(row);
      if (i.op === "function.value") addr(i.function);
      if (i.op === "global.get") {
        const field = slots.globals.indexOf(i.index);
        if (field >= 0) privateMask &= ~(1 << field);
      }
    }
  const external = new Set<number>();
  const publishing = new Set<number>();
  for (const e of mod.exports) {
    if (e.desc.kind === "func") external.add(physicalFunctionIndex(mod, e.desc.index));
    if (e.desc.kind === "global") {
      const field = slots.globals.indexOf(e.desc.index);
      if (field >= 0) privateMask &= ~(1 << field);
    }
  }
  if (mod.startFuncIdx !== undefined) external.add(physicalFunctionIndex(mod, mod.startFuncIdx));
  for (const [f, fn] of mod.functions.entries()) {
    const expr = scoped.has(f) ? invocationExpression(fn.body, slots.globals, slots.constructRecord) : undefined;
    if (scoped.has(f) && !expr) return;
    if (expr) {
      ownedBodies.set(f, expr);
      local[f] = 7;
    }
    const inspect = (i: NeutralInstr, mask: number) => {
      entrySites?.inspect(i);
      if (i.op === "function.value") addr(i.function);
      if ("blockType" in i && i.blockType.kind === "type") immutableSignatures.add(i.blockType.typeIdx);
      const callee = target(i);
      if (callee >= 0) {
        edge(callee, f, mask);
        if (consumers.has(callee)) directUsers.add(f);
      }
      if (i.op !== "global.get" && i.op !== "global.set") return;
      const field = slots.globals.indexOf(i.index);
      if (field < 0) return;
      if (i.op === "global.get") used[f] |= mask & (1 << field);
      else if (!scoped.has(f) && !(consumers.has(f) && field !== 0)) {
        if (field === 0) privateMask &= ~1;
        else publishing.add(f);
      }
    };
    if (expr) incomingContext(expr, slots.globals, inspect);
    else for (const row of rowsOf(fn.body, INSPECTED)) inspect(siteAt(row).op, 7);
  }
  if (!privateMask) return;
  for (const f of address) {
    const group = family(mod.functions[f]!.typeIdx);
    edge(f, group, 7);
  }
  /** What of the incoming context each function and family can read, itself or in a call. */
  const incoming = (): number[] => {
    const need = used.slice();
    const queue = need.flatMap((m, i) => (m ? [i] : []));
    for (let i = 0; i < queue.length; i++) {
      const callee = queue[i]!;
      for (const [caller, mask] of callers[callee]!) {
        const delta = need[callee]! & mask & ~need[caller]!;
        if (delta) {
          need[caller] |= delta;
          queue.push(caller);
        }
      }
    }
    return need;
  };
  let need = incoming();
  const published = new Map<number, Set<NeutralInstr>>();
  /** What a publishing function calls with the state that it got itself. */
  const passes = new Map<number, Set<number>>();
  for (const f of publishing) {
    const { body } = mod.functions[f]!;
    const calls = publishedCalls(body, slots.globals, (i) => {
      const callee = target(i);
      if ((need[callee]! & PUBLISHED) === 0) return "nothing";
      return extrasReaders.has(callee) ? "extras" : "all";
    });
    if (!calls) {
      privateMask &= ~PUBLISHED;
      break;
    }
    published.set(f, calls);
    local[f] = PUBLISHED;
  }
  if (privateMask & PUBLISHED && published.size) {
    // The callee's state comes from this function, not from its callers.
    for (const known of callers) for (const f of published.keys()) known.delete(f);
    for (const [f, calls] of published) {
      const others = new Set<number>();
      passes.set(f, others);
      walkInstructionDag(mod.functions[f]!.body, (i) => {
        const callee = target(i);
        if (callee < 0) return;
        edge(callee, f, calls.has(i) ? 7 & ~PUBLISHED : 7);
        if (!calls.has(i)) others.add(callee);
      });
    }
    need = incoming();
  }
  // The argument-count reader resets the caller's marker and vector after a
  // successful read. Reproduce that at its direct call sites. Its callers may
  // have consumed the state when they return or throw. Only absorb this effect
  // when every use goes through an owning adapter and nothing following the
  // call can read the prior values. Other publications remain ambient.
  if (consumers.size > 0 && privateMask & 6) {
    const passesOn = (callee: number, caller: number) => passes.get(caller)?.has(callee) ?? true;
    const users = [...directUsers].filter((f) => [...consumers].some((c) => callers[c]!.has(f) && passesOn(c, f)));
    if (
      [...consumers].some((f) => address.has(f) || external.has(f)) ||
      users.some((f) => external.has(f) || scoped.has(f))
    )
      privateMask &= 1;
    // A function without an adapter of its own leaves the effect to its callers.
    const resetting = new Set(users);
    const owners = new Set<number>();
    for (const callee of resetting)
      for (const caller of callers[callee]!.keys())
        if (passesOn(callee, caller)) (ownedBodies.has(caller) ? owners : resetting).add(caller);
    const read = (i: NeutralInstr) => {
      if (i.op === "global.get") {
        const field = slots.globals.indexOf(i.index);
        if (field >= 0) return 1 << field;
      }
      return need[target(i)] ?? 0;
    };
    for (const f of [...owners, ...resetting]) {
      if (f >= n || !(privateMask & 6)) continue;
      const body = ownedBodies.get(f) ?? mod.functions[f]!.body;
      const own = published.get(f);
      const consumes = (i: NeutralInstr) => resetting.has(target(i)) && !own?.has(i);
      privateMask &= ~(6 & usesAfterCall(body, consumes, (i) => (own?.has(i) ? 0 : read(i))));
    }
  }
  const semanticTypeMasks = identities.map((_, t) => need[family(t)]! & privateMask);
  const carriers = contextCarriers(mod, slots);
  const families = extendInvocationFamilies(mod.types, semanticTypeMasks, immutableSignatures, carriers);
  if (!families) return;
  const typeMasks = families.masks;
  const functionMasks = mod.functions.map(
    (fn, f) => (need[f]! & privateMask) | (address.has(f) ? typeMasks[fn.typeIdx]! : 0),
  );
  // Direct calls know their member even when its indirect family requires
  // extra formals. Supplying defaults there avoids inventing upstream demand.
  // A call of a family that got a field only to stay distinct supplies them too.
  const adaptCalls = new Set<number>();
  const adapt = (callee: number) => {
    for (const caller of callers[callee]!.keys()) if (caller < n) adaptCalls.add(caller);
  };
  for (const [f, mask] of functionMasks.entries()) if (mask !== (need[f]! & privateMask)) adapt(f);
  for (const [t, mask] of typeMasks.entries()) if (mask !== semanticTypeMasks[t]) adapt(family(t));
  return {
    entries,
    entrySites,
    semanticMasks: need.slice(0, n).map((m) => m & privateMask),
    adaptCalls,
    privateMask,
    local: local.map((m) => m & privateMask),
    functionMasks,
    types: families.types,
    carriers,
    typeMasks,
    semanticTypeMasks,
    ownedBodies,
    consumers,
    extrasReaders,
    published,
  };
}
