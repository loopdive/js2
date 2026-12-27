// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  isTailCall,
  isLocalAccess,
  rewriteChildren,
  walkChildren,
  walkInstructionDag,
  walkInstructions,
} from "../../../wasm/model/instruction-walk.js";
import { escaped } from "../../../wasm/model/branch-targets.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { accesses } from "./outline-cursor-slice-miss.js";
import { remapReceiverLocals } from "./receiver-arguments.js";

const minimum = 80;
const limit = 128;
const prefix = "__module_cold_chunk_";
type Choice = Extract<NeutralInstr, { op: "if" }>;
type Side = "then" | "else";
type Site = { op: Choice; side: Side };

export interface ColdRegionProfile {
  readonly schema: "wasmgc-cold-if-v1";
  readonly functions: readonly {
    readonly name: string;
    /** Raw function body bytes including local declarations and final end. */
    readonly bodySha256: string;
    readonly sites: readonly {
      /** Zero-based preorder of encoded if opcodes in this function. */
      readonly ifIndex: number;
      readonly thenHits: readonly number[];
      readonly elseHits: readonly number[];
    }[];
  }[];
}

function selectedSites(
  profile: ColdRegionProfile,
  functions: readonly WasmFunction<NeutralInstr>[],
  hashes: ReadonlyMap<number, string>,
) {
  const result = new Map<number, Map<number, Side>>();
  if (profile.schema !== "wasmgc-cold-if-v1") return result;
  const identities = new Map<string, number | undefined>();
  for (const [i, hash] of hashes) {
    const name = functions[i]?.name;
    if (!name) continue;
    const key = name + "\0" + hash;
    identities.set(key, identities.has(key) ? undefined : i);
  }
  const seen = new Set<number>();
  for (const { name, bodySha256, sites } of profile.functions) {
    const owner = identities.get(name + "\0" + bodySha256);
    if (owner === undefined) continue;
    if (seen.has(owner)) {
      result.delete(owner);
      continue;
    }
    seen.add(owner);
    const selected = new Map<number, Side>();
    const rows = new Set<number>();
    for (const { ifIndex, thenHits, elseHits } of sites) {
      if (!Number.isSafeInteger(ifIndex) || ifIndex < 0) continue;
      if (rows.has(ifIndex)) {
        selected.delete(ifIndex);
        continue;
      }
      rows.add(ifIndex);
      if (thenHits.length < 2 || thenHits.length !== elseHits.length) continue;
      const valid = (hits: readonly number[]) => Array.from(hits).every((n) => Number.isSafeInteger(n) && n >= 0);
      const hot = (hits: readonly number[]) => hits.every((n) => n >= 32);
      const cold = (hits: readonly number[]) => hits.every((n) => n === 0);
      if (!valid(thenHits) || !valid(elseHits)) continue;
      if (cold(thenHits) && hot(elseHits)) selected.set(ifIndex, "then");
      if (cold(elseHits) && hot(thenHits)) selected.set(ifIndex, "else");
    }
    if (selected.size) result.set(owner, selected);
  }
  return result;
}

// A straight-line write initializes the rest of that instruction buffer
// and its children. Writes in a child cannot initialize another path.
function incomingLocals(body: NeutralInstr[]): Set<number> {
  const incoming = new Set<number>();
  const initialized = new Set<number>();
  const frame = (ops: NeutralInstr[]) => ({ ops, offset: 0, writes: [] as number[] });
  const stack = [frame(body)];
  while (stack.length) {
    const current = stack.at(-1)!;
    const op = current.ops[current.offset++];
    if (!op) {
      for (const index of current.writes) initialized.delete(index);
      stack.pop();
      continue;
    }
    if (isLocalAccess(op) && !initialized.has(op.index)) {
      if (op.op === "local.get") incoming.add(op.index);
      else {
        initialized.add(op.index);
        current.writes.push(op.index);
      }
    }
    const children: NeutralInstr[][] = [];
    walkChildren(op, (child) => children.push(child));
    for (let i = children.length - 1; i >= 0; i--) stack.push(frame(children[i]!));
  }
  return incoming;
}

/** Move an empty-stack profiled if arm to a typed private function. */
export function outlineColdRegions<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  profile: ColdRegionProfile,
  hashes: ReadonlyMap<number, string>,
): M {
  if (mod.imports.length) return mod;
  const selected = selectedSites(profile, mod.functions, hashes);
  if (!selected.size) return mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  type Candidate = {
    site: Site;
    cold: NeutralInstr[];
    results: ValType[];
    sig: FuncTypeDef;
    owner: number;
    size: number;
    terminal: boolean;
    incoming: Set<number>;
    used: Set<number>;
    bodies: Set<NeutralInstr[]>;
  };
  const plans: Candidate[] = [];
  for (const [owner, row] of selected) {
    const fn = mod.functions[owner]!;
    const sig = entries[fn.typeIdx]?.definition;
    if (sig?.kind !== "func" || fn.name.startsWith(prefix)) continue;
    const sites = new Map<Choice, Side>();
    const occurrences = new Set<Choice>();
    let ordinal = 0;
    // Profile IDs count each encoded occurrence. Reused instruction objects
    // cannot identify a unique site and are excluded from outlining.
    walkInstructions(fn.body, (op) => {
      if (op.op !== "if") return;
      const side = row.get(ordinal++);
      if (occurrences.has(op)) sites.delete(op);
      else if (side) sites.set(op, side);
      occurrences.add(op);
    });
    if (!sites.size) continue;
    const uses = new Map<number, number>();
    const parents = new Map<NeutralInstr[], number>([[fn.body, 1]]);
    walkInstructionDag(fn.body, (op) => {
      if (isLocalAccess(op)) uses.set(op.index, (uses.get(op.index) ?? 0) + 1);
      walkChildren(op, (child) => parents.set(child, (parents.get(child) ?? 0) + 1));
    });
    const pending = [fn.body];
    const visit = new Set<NeutralInstr[]>();
    for (const ops of pending) {
      if (visit.has(ops) || parents.get(ops) !== 1) continue;
      visit.add(ops);
      for (const op of ops) {
        if (op.op === "try_table") continue;
        walkChildren(op, (child) => pending.push(child));
        if (op.op !== "if" || op.blockType.kind === "type") continue;
        const side = sites.get(op);
        const cold = side && op[side];
        if (!side || !cold?.length || parents.get(cold) !== 1) continue;
        const end = cold.at(-1);
        const terminal = end !== undefined && (end.op === "return" || isTailCall(end));
        const { size, used, written } = accesses(cold);
        if (size < minimum || size > (terminal ? 8000 : 2400) || used.size > (terminal ? 1024 : 64)) continue;
        if (escaped(terminal ? cold.slice(0, -1) : cold)) continue;
        const counts = new Map<number, number>();
        const bodies = new Set<NeutralInstr[]>([cold]);
        let closed = true;
        walkInstructionDag(cold, (instr) => {
          if (isLocalAccess(instr) && written.has(instr.index))
            counts.set(instr.index, (counts.get(instr.index) ?? 0) + 1);
          walkChildren(instr, (child) => {
            if (parents.get(child) !== 1) closed = false;
            bodies.add(child);
          });
        });
        if (!closed) continue;
        const incoming = incomingLocals(cold);
        // A falling-through arm cannot publish changed locals to another
        // region or loop iteration. A function exit has no such successor.
        if (!terminal && [...written].some((i) => counts.get(i) !== uses.get(i) || incoming.has(i))) continue;
        plans.push({
          site: { op, side },
          cold,
          results: terminal ? sig.results : op.blockType.kind === "val" ? [op.blockType.type] : [],
          sig,
          owner,
          size,
          terminal,
          incoming,
          used,
          bodies,
        });
      }
    }
  }
  plans.sort((a, b) => b.size - a.size || a.owner - b.owner);
  const types = [...mod.types],
    functions = [...mod.functions];
  const helpers = new Map<string, number>();
  const choices = new Map<
    number,
    { arity: number; sites: Map<Choice, { side: Side; call: NeutralInstr[] }>; bodies: Set<NeutralInstr[]> }
  >();
  let moved = 0;
  for (const { owner, site, cold, results, sig, used, size, bodies, terminal, incoming } of plans) {
    if (moved + size > 24_000) continue;
    const arity = sig.params.length;
    const group = choices.get(owner) ?? { arity, sites: new Map(), bodies: new Set() };
    if (group.sites.size >= 4 || [...bodies].some((body) => group.bodies.has(body))) continue;
    const fn = mod.functions[owner]!;
    const localType = (i: number) => sig.params[i] ?? fn.locals[i - arity]?.type;
    const inputs = [...incoming];
    if (inputs.length > 10 || [...used].some((i) => !localType(i))) continue;
    const live = new Set(inputs);
    const scratch = [...used].filter((i) => !live.has(i));
    const indices = new Map([...inputs, ...scratch].map((i, index) => [i, index]));
    const params = inputs.map((i) => localType(i)!);
    const locals = scratch.map((i) => ({ name: fn.locals[i - arity]?.name ?? "scratch_" + i, type: localType(i)! }));
    const body = remapReceiverLocals(cold, (i) => indices.get(i)!);
    const key = JSON.stringify([params, results, locals.map((local) => local.type), body], (_, value) =>
      typeof value === "bigint"
        ? { bigint: String(value) }
        : typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))
          ? { number: Object.is(value, -0) ? "-0" : String(value) }
          : value,
    );
    let target = helpers.get(key);
    if (target === undefined) {
      if (helpers.size >= limit) continue;
      const typeIdx = entries.length + types.length - mod.types.length;
      types.push({ kind: "func", params, results });
      target = functions.push({ name: prefix + "region_" + helpers.size, exported: false, typeIdx, locals, body }) - 1;
      helpers.set(key, target);
    }
    group.sites.set(site.op, {
      side: site.side,
      call: [...inputs.map(get), { op: terminal ? "return_call" : "call", funcIdx: target }],
    });
    for (const body of bodies) group.bodies.add(body);
    choices.set(owner, group);
    moved += size;
  }
  for (const [owner, { arity, sites }] of choices) {
    const fn = mod.functions[owner]!;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    const replace = (ops: NeutralInstr[]): NeutralInstr[] => {
      const prior = memo.get(ops);
      if (prior) return prior;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (const op of ops) {
        const site = op.op === "if" && sites.get(op);
        if (site && op.op === "if")
          out.push({
            ...op,
            then: site.side === "then" ? site.call : replace(op.then),
            ...(op.else && { else: site.side === "else" ? site.call : replace(op.else) }),
          });
        else out.push(rewriteChildren(op, replace));
      }
      return out;
    };
    const body = replace(fn.body);
    const hotLocals = [...accesses(body).used].filter((i) => i >= arity);
    const hotMap = new Map(hotLocals.map((i, local) => [i, arity + local]));
    functions[owner] = {
      ...fn,
      body: remapReceiverLocals(body, (i) => hotMap.get(i) ?? i),
      locals: hotLocals.map((i) => fn.locals[i - arity]!),
    };
  }
  return helpers.size ? { ...mod, functions, types } : mod;
}
