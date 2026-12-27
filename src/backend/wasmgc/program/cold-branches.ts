// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { I31_DIFFERENCE_MISS } from "../../../shared/contracts/dynamic-operator-helpers.js";
import { rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import { atPosition, type Instr, SOURCE_POS, type SourcePos, type ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  CodeEntry,
  Packed,
  PackedCode,
  PackedFunction,
  PackedStorage,
} from "../../../wasm/physical/packed-code.js";
import { accessedLocal, calleeIn, listRewriter, withNested } from "../../../wasm/physical/packed-lists.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { remapReceiverLocals } from "./receiver-arguments.js";

interface Arm {
  args: NeutralInstr[];
  params: ValType[];
  body: NeutralInstr[];
  locals?: WasmFunction<NeutralInstr>["locals"];
}
/** The arms of an `if` by their place among the lists nested in its row. */
const ARMS = { then: 0, else: 1 } as const;
type Side = keyof typeof ARMS;
/** An `if` with an arm to share, and what the call in its place takes. */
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
  if (body && throws >= 3 && size >= 42 && params.length <= 16) return { args, params, body };
}

/** Arms are the same where only what the calls pass differs. */
function addSite(groups: Groups, arm: Arm, functionIndex: number, row: number): void {
  const key = JSON.stringify([arm.params, arm.locals, arm.body], (_, value) =>
    typeof value === "bigint"
      ? { bigint: String(value) }
      : typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))
        ? { number: Object.is(value, -0) ? "-0" : String(value) }
        : value,
  );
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
      const arm = code.nestedIn(row)[ARMS.else];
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
function survivingSites({ code, functions }: PackedStorage, groups: Groups, side: Side) {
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
        for (const inner of code.nestedIn(row)) if (at++ !== ARMS[side] || !site) lists.add(inner);
      }
  }
  return live;
}

/** Share only repeated throw-heavy arms. The caller retains the original
 * conditional, success path and exception handler around each call. */
export function outlineFailureArms<M extends PhysicalModuleStorage<NeutralInstr>>(mod: Packed<M>): Packed<M> {
  if (mod.imports.length) return mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  return outlineGroups(mod, failureArms(mod, entries), entries.length, "__cold_write_", { kind: "anyref" });
}

/** Code that several places share comes from none of them; the call at each place keeps the place. */
export const shared = (ops: readonly NeutralInstr[]): NeutralInstr[] =>
  ops.map((op) => rewriteChildren({ ...op, [SOURCE_POS]: undefined }, shared));

function firstPosition(code: PackedCode, list: number): SourcePos | undefined {
  let position: SourcePos | undefined;
  code.walk(list, (row) => void (position ??= code.position(row)));
  return position;
}

function outlineGroups<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  groups: Groups,
  nextType: number,
  name: string,
  result: ValType,
  side: Side = "else",
): Packed<M> {
  const { code } = mod;
  const types = [...mod.types];
  const functions = [...mod.functions];
  /** By function, what stands in the place of the arm of each site. */
  const edits = new Map<number, Map<number, number>>();
  const live = survivingSites(mod, groups, side);
  for (const { arm, sites: candidates } of groups.values()) {
    const sites = candidates.filter((site) => live.has(site));
    if (sites.length < 2) continue;
    const funcIdx = functions.length;
    types.push({ kind: "func", params: arm.params, results: [result] });
    functions.push({
      name: name + (funcIdx - mod.functions.length + 1),
      locals: arm.locals ?? [],
      typeIdx: nextType++,
      exported: false,
      list: code.pack(shared(arm.body)),
    });
    for (const { functionIndex, row, args } of sites) {
      const changes = edits.get(functionIndex) ?? new Map<number, number>();
      const position = firstPosition(code, code.nestedIn(row)[ARMS[side]]!);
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
          return withNested(code, row, (inner, at) => (call !== undefined && at === ARMS[side] ? call : child(inner)));
        }),
    );
    const fn = functions[index]!;
    functions[index] = { ...fn, list: replaceArms(fn.list) };
  }
  return { ...mod, functions, types };
}

const SIGNED_TESTS = new Set<string>(["i32.lt_s", "i32.le_s", "i32.gt_s", "i32.ge_s"]);

/** What the arm of the `if` in a row reads, if that arm can be shared. The list of the row begins at `start`. */
type InputsOf = (
  code: PackedCode,
  row: number,
  start: number,
  isProbe: (row: number) => boolean,
) => readonly number[] | undefined;

const relationalInputs: InputsOf = (code, row, start, isProbe) => {
  const first = row - 7;
  if (first < start || resultOfIf(code, row) !== "i32") return;
  const [lhs, rhs, saved] = [first, first + 1, first + 3].map((at) => code.word(at, 0));
  const then = code.nestedIn(row)[ARMS.then]!;
  const answer = code.start(then);
  if (
    code.is(first, "local.get") &&
    code.is(first + 1, "local.get") &&
    lhs !== rhs &&
    isProbe(first + 2) &&
    code.is(first + 3, "local.set") &&
    saved !== lhs &&
    saved !== rhs &&
    code.is(first + 4, "local.get", saved) &&
    code.is(first + 5, "i32.const", I31_DIFFERENCE_MISS) &&
    code.is(first + 6, "i32.ne") &&
    code.end(then) - answer === 3 &&
    code.is(answer, "local.get", saved) &&
    code.is(answer + 1, "i32.const", 0) &&
    SIGNED_TESTS.has(code.name(answer + 2))
  )
    return [lhs!, rhs!];
};

/** Operations that leave an arm or run a part of it again. */
const JUMPS = new Set<string>([
  "br",
  "br_if",
  "br_on_non_null",
  "br_table",
  "return",
  "return_call",
  "function.tail_call",
  "loop",
  "try_table",
  "rethrow",
  "end",
]);

// Cold scratch must start initialized along every path that reads it and have
// no occurrence outside the private arm. Only read-only inputs can enter.
function closedArm(
  code: PackedCode,
  fn: PackedFunction,
  sig: FuncTypeDef,
  arm: number,
  inputs: readonly number[],
  uses: ReadonlyMap<number, number>,
  parents: ReadonlyMap<number, number>,
): Arm | undefined {
  const scratch = new Map<number, number>();
  const counts = new Map<number, number>();
  const locals: WasmFunction<NeutralInstr>["locals"] = [];
  let size = 0;
  function verify(list: number, initialized: Set<number>, depth: number): boolean {
    if (depth > 32 || parents.get(list) !== 1) return false;
    for (let row = code.start(list); row < code.end(list); row++) {
      if (++size > 1600 || JUMPS.has(code.name(row))) return false;
      const index = accessedLocal(code, row);
      if (index !== undefined) {
        count(counts, index);
        if (code.is(row, "local.get")) {
          if (!initialized.has(index)) return false;
        } else {
          const local = fn.locals[index - sig.params.length];
          if (!local || inputs.includes(index)) return false;
          if (!scratch.has(index)) {
            scratch.set(index, inputs.length + locals.length);
            locals.push({ name: "scratch_" + locals.length, type: local.type });
          }
          initialized.add(index);
        }
      }
      if (!code.nestedIn(row).every((inner) => verify(inner, new Set(initialized), depth + 1))) return false;
    }
    return true;
  }
  if (!verify(arm, new Set(inputs), 0) || size < 80) return;
  if ([...scratch.keys()].some((local) => uses.get(local) !== counts.get(local))) return;
  const params = inputs.map((i) => sig.params[i] ?? fn.locals[i - sig.params.length]!.type);
  if (!params.every((t) => t.kind === "anyref")) return;
  const map = new Map([...scratch, ...inputs.map((local, i) => [local, i] as const)]);
  const body = remapReceiverLocals(code.unpack(arm, new Map()) as NeutralInstr[], (i) => map.get(i)!);
  return { args: inputs.map(get), params, body, locals };
}

/** Keep all coercions in their existing order, sharing only identical
 * fallback bodies behind the exact native i31 difference test. */
export const outlineRelationalMissArms = <M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  probe: number | undefined,
): Packed<M> =>
  outlineCheckedArms(mod, probe, "else", "__module_cold_chunk_relational_", { kind: "i32" }, relationalInputs);

/** The test of the identity stands in front of the `if`, and its arm begins with the receiver. */
const builtinInputs: InputsOf = (code, row, start, isProbe) => {
  if (row === start || resultOfIf(code, row) !== "anyref" || !isProbe(row - 1)) return;
  const then = code.nestedIn(row)[ARMS.then]!;
  const receiver = code.start(then);
  return !code.isEmpty(then) && code.is(receiver, "local.get") ? [code.word(receiver, 0)] : undefined;
};

/** Keep the identity test, singleton resolution and general call in the
 * caller. Share large builtin implementations with one read-only receiver. */
export const outlineBuiltinArms = <M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  identity: number | undefined,
): Packed<M> =>
  outlineCheckedArms(mod, identity, "then", "__module_cold_chunk_builtin_", { kind: "anyref" }, builtinInputs);

function outlineCheckedArms<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: Packed<M>,
  probe: number | undefined,
  side: Side,
  name: string,
  result: ValType,
  inputsOf: InputsOf,
): Packed<M> {
  if (probe === undefined || mod.imports.length) return mod;
  const { code } = mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  const callee = calleeIn(mod);
  const isProbe = (row: number) => callee(row) === probe;
  const probes = code.holding(isProbe);
  const groups: Groups = new Map();
  for (const [index, fn] of mod.functions.entries()) {
    const sig = entries[fn.typeIdx]?.definition;
    if (sig?.kind !== "func" || !probes(fn.list)) continue;
    const uses = new Map<number, number>();
    const parents = new Map<number, number>();
    const insideHandler = new Set<number>();
    const lists = new Set([fn.list]);
    const candidates: { list: number; row: number; arm: number; inputs: readonly number[] }[] = [];
    for (const list of lists) {
      const start = code.start(list);
      for (let row = start; row < code.end(list); row++) {
        const local = accessedLocal(code, row);
        if (local !== undefined) count(uses, local);
        const nested = code.nestedIn(row);
        const isHandler = nested.length > 0 && code.is(row, "try_table");
        for (const inner of nested) {
          if (isHandler) code.innerFirst(inner, insideHandler);
          lists.add(inner);
          count(parents, inner);
        }
        // An arm is only shared where the `if` has both.
        const inputs = nested.length === 2 ? inputsOf(code, row, start, isProbe) : undefined;
        if (inputs) candidates.push({ list, row, arm: nested[ARMS[side]]!, inputs });
      }
    }
    for (const { list, row, arm: body, inputs } of candidates) {
      const arm = insideHandler.has(list) ? undefined : closedArm(code, fn, sig, body, inputs, uses, parents);
      if (arm) addSite(groups, arm, index, row);
    }
  }
  return outlineGroups(mod, groups, entries.length, name, result, side);
}
