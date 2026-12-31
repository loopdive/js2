// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { codeText, withoutOrigin } from "../../../wasm/model/instruction-walk.js";
import { atPosition, type Instr, type ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  CodeEntry,
  Packed,
  PackedCode,
  PackedFunction,
  PackedStorage,
} from "../../../wasm/physical/packed-code.js";
import { accessedLocal, firstPosition, listRewriter } from "../../../wasm/physical/packed-lists.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";

interface Arm {
  args: NeutralInstr[];
  params: ValType[];
  body: NeutralInstr[];
}
/** The place of the `else` arm among the lists nested in the row of an `if`. */
const ELSE = 1;
/** An `if` with an `else` arm to share, and what the call in its place takes. */
interface Site {
  readonly functionIndex: number;
  readonly row: number;
  readonly args: readonly NeutralInstr[];
}
type Groups = Map<string, { readonly arm: Arm; readonly sites: Site[] }>;

/** The kind of the only result of the `if` in a row. */
function resultOfIf(code: PackedCode, row: number): ValType["kind"] | undefined {
  const part = code.part(row);
  return part?.op === "if" && part.blockType.kind === "val" ? part.blockType.type.kind : undefined;
}

const count = (counts: Map<number, number>, key: number) => void counts.set(key, (counts.get(key) ?? 0) + 1);

// A primitive fallback can initialize the realm and inspect a prototype before
// throwing. Only locals, immutable messages and site numbers can move before
// those effects. A typed, parameterless if arm has its own operand stack.
function candidate(
  mod: PackedStorage,
  fn: PackedFunction,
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
      if (++size > 192) return;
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
            uses.get(op.index) !== 2 ||
            type(op.index)?.kind !== "anyref"
          )
            return;
          i++;
          break;
        case "local.get": {
          const t = type(op.index);
          if (t?.kind !== "anyref") return;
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
  if (body && throws >= 3 && size >= 42 && params.length <= 16) return { args, params, body: withoutOrigin(body) };
}

/** Arms are the same where only what the calls pass differs. */
function addSite(groups: Groups, arm: Arm, functionIndex: number, row: number): void {
  const key = codeText([arm.params, arm.body]);
  const group = groups.get(key) ?? { arm, sites: [] };
  group.sites.push({ functionIndex, row, args: arm.args });
  groups.set(key, group);
}

function failureArms(mod: PackedStorage, entries: ReturnType<typeof indexPhysicalTypes>["entries"]): Groups {
  const { code } = mod;
  const groups: Groups = new Map();
  const throws = code.holding((row) => code.is(row, "throw"));
  const lists = new Map<number, Instr[]>();
  for (const [index, fn] of mod.functions.entries()) {
    const sig = entries[fn.typeIdx]?.definition;
    // An arm is only moved if it throws.
    if (sig?.kind !== "func" || !throws(fn.list)) continue;
    const choices: { readonly row: number; readonly arm: number }[] = [];
    const uses = new Map<number, number>();
    code.walk(fn.list, (row) => {
      const local = accessedLocal(code, row);
      if (local !== undefined) count(uses, local);
      if (resultOfIf(code, row) !== "anyref") return;
      const arm = code.nestedIn(row)[ELSE];
      if (arm === undefined || code.end(arm) - code.start(arm) < 3) return;
      const first = code.start(arm);
      if (code.is(first, "local.get") && code.is(first + 1, "call") && code.is(first + 2, "if"))
        choices.push({ row, arm });
    });
    for (const { row, arm: list } of choices) {
      const arm = candidate(mod, fn, sig, uses, code.unpack(list, lists) as NeutralInstr[]);
      if (arm) addSite(groups, arm, index, row);
    }
  }
  return groups;
}

// Count only sites that survive replacement of outer arms. A shared subtree
// can still be reached from another parent. If a group then drops below two
// sites, conservatively leave its whole arm in place.
function survivingSites({ code, functions }: PackedStorage, groups: Groups) {
  const pending = new Map<number, Map<number, Site>>();
  for (const { sites } of groups.values()) {
    if (sites.length < 2) continue;
    for (const site of sites) {
      const byRow = pending.get(site.functionIndex) ?? new Map<number, Site>();
      pending.set(site.functionIndex, byRow.set(site.row, site));
    }
  }
  const live = new Set<Site>();
  for (const [index, byRow] of pending) {
    const lists = new Set([functions[index]!.list]);
    for (const list of lists)
      for (let row = code.start(list); row < code.end(list); row++) {
        const site = byRow.get(row);
        if (site) live.add(site);
        let at = 0;
        for (const inner of code.nestedIn(row)) if (at++ !== ELSE || !site) lists.add(inner);
      }
  }
  return live;
}

/** Share only repeated throw-heavy arms. The caller retains the original
 * conditional, success path and exception handler around each call. */
export function outlineFailureArms<M extends PhysicalModuleStorage<NeutralInstr>>(mod: Packed<M>): Packed<M> {
  if (mod.imports.length) return mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  return outlineGroups(mod, failureArms(mod, entries), entries.length);
}

function outlineGroups<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  groups: Groups,
  nextType: number,
): Packed<M> {
  const { code } = mod;
  const types = [...mod.types];
  const functions = [...mod.functions];
  /** By function, what stands in the place of the arm of each site. */
  const edits = new Map<number, Map<number, number>>();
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
      list: code.pack(arm.body),
    });
    for (const { functionIndex, row, args } of sites) {
      const changes = edits.get(functionIndex) ?? new Map<number, number>();
      const position = firstPosition(code, code.nestedIn(row)[ELSE]!);
      changes.set(row, code.add([...args, atPosition<NeutralInstr>({ op: "call", funcIdx }, position)]));
      edits.set(functionIndex, changes);
    }
  }
  if (!edits.size) return mod;
  for (const [index, changes] of edits) {
    const replaceArms = listRewriter(
      code,
      (row) => changes.has(row),
      (list, child) =>
        code.rowsOf(list).map((row): CodeEntry => {
          const call = changes.get(row);
          return code.withNested(row, (inner, at) => (call !== undefined && at === ELSE ? call : child(inner)));
        }),
    );
    const fn = functions[index]!;
    functions[index] = { ...fn, list: replaceArms(fn.list) };
  }
  return { ...mod, functions, types };
}
