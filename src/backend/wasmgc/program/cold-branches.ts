// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  isLocalAccess,
  rewriteChildren,
  walkChildren,
  walkInstructionDag,
} from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";

type Choice = Extract<NeutralInstr, { op: "if" }>;
interface Arm {
  args: NeutralInstr[];
  params: ValType[];
  body: NeutralInstr[];
}
interface Site {
  index: number;
  branch: Choice;
  args: NeutralInstr[];
}

// A primitive fallback can initialize the realm and inspect a prototype before
// throwing. Only locals, immutable messages and site numbers can move before
// those effects. A typed, parameterless if arm has its own operand stack.
function candidate(
  mod: PhysicalModuleStorage<NeutralInstr>,
  fn: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  uses: Map<number, number>,
  arm: NeutralInstr[],
): Arm | undefined {
  const params: ValType[] = [];
  const args: NeutralInstr[] = [];
  const inputs = new Map<number, number>();
  const type = (i: number) => sig.params[i] ?? fn.locals[i - sig.params.length]?.type;
  let throws = 0,
    size = 0;
  function input(op: NeutralInstr, t: ValType) {
    args.push(op);
    return get(params.push(t) - 1);
  }

  function lower(ops: NeutralInstr[], depth: number): NeutralInstr[] | undefined {
    if (depth > 12) return;
    const out: NeutralInstr[] = [];
    for (let i = 0; i < ops.length; i++) {
      const op = ops[i]!,
        next = ops[i + 1];
      if (++size > 192 || "sourcePos" in op) return;
      switch (op.op) {
        case "if": {
          if (op.blockType.kind === "type") return;
          const yes = lower(op.then, depth + 1);
          const no = op.else && lower(op.else, depth + 1);
          if (!yes || (op.else && !no)) return;
          out.push({ ...op, then: yes, else: no });
          break;
        }
        case "local.set":
          // The spill must be private even along exceptional exits and backedges.
          if (
            next?.op !== "local.get" ||
            next.index !== op.index ||
            next.sourcePos !== undefined ||
            uses.get(op.index) !== 2 ||
            type(op.index)?.kind !== "anyref"
          )
            return;
          i++;
          break;
        case "local.get": {
          const t = type(op.index);
          // (#9051) An i32 is the answer of a test in front of the arm.
          if (t?.kind !== "anyref" && t?.kind !== "i32") return;
          const saved = inputs.get(op.index);
          if (saved !== undefined) out.push(get(saved));
          else {
            inputs.set(op.index, params.length);
            out.push(input(op, t));
          }
          break;
        }
        case "global.get": {
          const g = mod.globals[op.index];
          out.push(next?.op === "call" && ops[i + 2]?.op === "throw" && g && !g.mutable ? input(op, g.type) : op);
          break;
        }
        case "i32.const":
          out.push(next?.op === "call" ? input(op, { kind: "i32" }) : op);
          break;
        case "throw":
          throws++;
          out.push(op);
          break;
        case "call":
        case "object.is_null":
        case "i32.ne":
        case "i32.eqz":
        case "unreachable":
          out.push(op);
          break;
        default:
          return;
      }
    }
    return out;
  }

  const body = lower(arm, 0);
  if (body && throws >= 3 && size >= 42 && params.length <= 16) return { args, params, body };
}

// Preserve sharing and stack safety even if the original method is deeply nested.
function replaceArms(fn: WasmFunction<NeutralInstr>, sites: Map<Choice, NeutralInstr[]>): WasmFunction<NeutralInstr> {
  const lists = new Map<NeutralInstr[], NeutralInstr[]>();
  function visit(ops: NeutralInstr[]) {
    let dst = lists.get(ops);
    if (!dst) lists.set(ops, (dst = []));
    return dst;
  }
  const body = visit(fn.body);
  for (const [source, out] of lists) {
    for (const op of source) {
      const replacement = op.op === "if" && sites.get(op);
      if (op.op === "if" && replacement) out.push({ ...op, then: visit(op.then), else: replacement });
      else out.push(rewriteChildren(op, visit));
    }
  }
  return { ...fn, body };
}

function collect(mod: PhysicalModuleStorage<NeutralInstr>, entries: ReturnType<typeof indexPhysicalTypes>["entries"]) {
  const groups = new Map<string, { arm: Arm; sites: Site[] }>();
  for (const [index, fn] of mod.functions.entries()) {
    const sig = entries[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") continue;
    const choices = new Set<Choice>();
    const uses = new Map<number, number>();
    walkInstructionDag(fn.body, (op) => {
      if (isLocalAccess(op)) uses.set(op.index, (uses.get(op.index) ?? 0) + 1);
      if (
        op.op === "if" &&
        op.blockType.kind === "val" &&
        op.blockType.type.kind === "anyref" &&
        op.else?.[0]?.op === "local.get" &&
        op.else[op.else[1]?.op === "call" ? 2 : 1]?.op === "if"
      )
        choices.add(op);
    });
    for (const branch of choices) {
      const arm = candidate(mod, fn, sig, uses, branch.else!);
      if (!arm) continue;
      // The admitted instructions contain only integer immediates, type
      // handles and names. Distinct calls, tags and mutable globals stay distinct.
      const key = JSON.stringify([arm.params, arm.body]);
      const group = groups.get(key) ?? { arm, sites: [] };
      group.sites.push({ index, branch, args: arm.args });
      groups.set(key, group);
    }
  }
  return groups;
}

// Count only sites that survive replacement of outer arms. A shared subtree
// can still be reached from another parent. If a group then drops below two
// sites, conservatively leave its whole arm in place.
function survivingSites(mod: PhysicalModuleStorage<NeutralInstr>, groups: ReturnType<typeof collect>) {
  const pending = new Map<number, Map<Choice, Site>>();
  for (const { sites } of groups.values()) {
    if (sites.length < 2) continue;
    for (const site of sites) {
      const byBranch = pending.get(site.index) ?? new Map<Choice, Site>();
      byBranch.set(site.branch, site);
      pending.set(site.index, byBranch);
    }
  }
  const live = new Set<Site>();
  for (const [index, byBranch] of pending) {
    const lists = new Set([mod.functions[index]!.body]);
    for (const ops of lists) {
      for (const op of ops) {
        const site = op.op === "if" && byBranch.get(op);
        if (site) {
          live.add(site);
          lists.add(site.branch.then);
        } else walkChildren(op, (child) => lists.add(child));
      }
    }
  }
  return live;
}

/** Share only repeated throw-heavy arms. The caller retains the original
 * conditional, success path and exception handler around each call. */
export function outlineFailureArms<M extends PhysicalModuleStorage<NeutralInstr>>(mod: M): M {
  if (mod.imports.length) return mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  const types = [...mod.types];
  const functions = [...mod.functions];
  const edits = new Map<number, Map<Choice, NeutralInstr[]>>();
  let nextType = entries.length;
  const groups = collect(mod, entries);
  const live = survivingSites(mod, groups);
  for (const { arm, sites: candidates } of groups.values()) {
    const sites = candidates.filter((site) => live.has(site));
    if (sites.length < 2) continue;
    const funcIdx = functions.length;
    types.push({ kind: "func", params: arm.params, results: [{ kind: "anyref" }] });
    functions.push({
      name: "__cold_write_" + (funcIdx - mod.functions.length + 1),
      locals: [],
      typeIdx: nextType++,
      exported: false,
      body: arm.body,
    });
    for (const { index, branch, args } of sites) {
      const changes = edits.get(index) ?? new Map<Choice, NeutralInstr[]>();
      changes.set(branch, [...args, { op: "call", funcIdx }]);
      edits.set(index, changes);
    }
  }
  if (!edits.size) return mod;
  for (const [index, changes] of edits) functions[index] = replaceArms(functions[index]!, changes);
  return { ...mod, functions, types };
}
