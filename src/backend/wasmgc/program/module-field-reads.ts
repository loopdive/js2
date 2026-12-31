// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { walkChildren } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { callersOf, holding } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { createReceiverLayoutBodies, NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { literalPropertyKey } from "./literal-property-key.js";
import type { ModuleFieldStorage } from "./module-field-storage.js";
import { specializeModuleSwitches } from "./module-field-switch.js";

const writesGlobals = holding("global.set");

type Bodies = ReturnType<typeof createReceiverLayoutBodies>;
type Children = (op: NeutralInstr, visit: (ops: NeutralInstr[]) => NeutralInstr[]) => NeutralInstr;
interface Root {
  reads: number;
  keys: Map<number, number>;
  start: number;
}

// A saved operand can have earlier arguments pushed above it. Cross only loads within
// the same straight-line sequence, never a call, assignment or control-flow edge.
function moduleOwner(ops: NeutralInstr[], i: number): number | undefined {
  const base = ops[i];
  if (base?.op === "global.get") return base.index;
  if (base?.op !== "local.get") return;
  let at = i - 1;
  while (ops[at]?.op === "local.get" || ops[at]?.op === "global.get") at--;
  const save = ops[at],
    source = ops[at - 1];
  if (save?.op === "local.set" && save.index === base.index && source?.op === "global.get") return source.index;
}

/** One live descriptor per (variable's global, literal), shared across all callers. Run
 * after compact lowering so the binder can test for lazy storage without exposing it.
 * The receiver pass already checked descriptor identity and all structural writers. */
export function specializeModuleFields<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  slots: NativeReceiverSlots,
  fused: number,
  children: Children,
  bodies: Bodies,
  identity?: number,
  publishStorage?: (plan: ModuleFieldStorage) => void,
): M {
  if (mod.imports.length) return mod;
  const roots = new Map<number, Root>();
  const sites = new WeakMap<NeutralInstr[], Map<number, Root>>();
  const affected = new Set<number>();
  const writes = new Map<number, Set<number>>();
  const readsFields = callersOf(mod, [fused]);
  for (const [index, fn] of mod.functions.entries()) {
    if (!readsFields(fn.body) && !writesGlobals(fn.body)) continue;
    const seen = new WeakSet<NeutralInstr[]>();
    function scan(ops: NeutralInstr[]) {
      if (seen.has(ops)) return;
      seen.add(ops);
      for (const [i, op] of ops.entries()) {
        walkChildren(op, scan);
        if (op.op === "global.set") {
          let writers = writes.get(op.index);
          if (!writers) writes.set(op.index, (writers = new Set()));
          writers.add(index);
        }
        if (op.op !== "call" || physicalFunctionIndex(mod, op.funcIdx) !== fused) continue;
        const key = ops[i - 2];
        if (key?.op !== "global.get" || ops[i - 1]?.op !== "i32.const") continue;
        if (!literalPropertyKey(mod.globals[key.index], slots.hashedString)) continue;
        const owner = moduleOwner(ops, i - 3);
        if (owner === undefined || !mod.globals[owner]?.mutable) continue;
        let root = roots.get(owner);
        if (!root) roots.set(owner, (root = { reads: 0, keys: new Map(), start: 0 }));
        root.reads++;
        root.keys.set(key.index, 0);
        let reads = sites.get(ops);
        if (!reads) sites.set(ops, (reads = new Map()));
        reads.set(i - 3, root);
        affected.add(index);
      }
    }
    scan(fn.body);
  }

  let length = 0;
  for (const [owner, root] of roots) {
    if (root.reads < 8 || length + root.keys.size > 384) {
      root.keys.clear();
      roots.delete(owner);
      continue;
    }
    root.start = length;
    for (const key of root.keys.keys()) root.keys.set(key, length++);
    for (const index of writes.get(owner) ?? []) affected.add(index);
  }
  if (!length) return mod;
  const vector = mod.globals.length,
    bind = mod.functions.length;
  const fields = bodies.moduleFields(vector, length);
  const functions = [...mod.functions];
  const types = indexPhysicalTypes(mod.types).entries;
  for (const index of affected) {
    const fn = functions[index]!,
      sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") return mod;
    const value = sig.params.length + fn.locals.length;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    let reads = false,
      writes = false;
    function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
      const existing = memo.get(ops);
      if (existing) return existing;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      const uses = sites.get(ops);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!,
          key = ops[i + 1];
        const slot = key?.op === "global.get" ? uses?.get(i)?.keys.get(key.index) : undefined;
        if (slot !== undefined) {
          reads = true;
          out.push(...bodies.read({ op: "global.get", index: vector }, value, op, key!, ops[i + 2]!, slot, bind));
          i += 3;
          continue;
        }
        out.push(children(op, rewrite));
        const root = op.op === "global.set" && roots.get(op.index);
        if (root) {
          // No user code can run between assignment and invalidation. An accessor
          // can replace the binding during a miss, so the binder never caches after Get.
          writes = true;
          out.push(...fields.clear(root.start, root.keys.size));
        }
      }
      return out;
    }
    const body = rewrite(fn.body);
    const locals = reads ? [...fn.locals, { name: "moduleValue", type: { kind: "anyref" as const } }] : fn.locals;
    if (reads || writes) functions[index] = { ...fn, body, locals };
  }
  const complete = { ...mod, globals: [...mod.globals, fields.vector], functions: [...functions, fields.bind] };
  publishStorage?.({
    vector,
    length,
    sentinel: bodies.sentinel,
    binder: bind,
    object: slots.object,
    propMap: slots.propMap,
    propEntry: slots.propEntry,
    arrays: slots.arrays,
    hashedString: slots.hashedString,
    fields: [...roots.values()].flatMap((root) => [...root.keys.keys()].map((key) => ({ key }))),
  });
  return identity === undefined
    ? complete
    : specializeModuleSwitches(complete, slots, vector, length, bind, identity, affected, children);
}
