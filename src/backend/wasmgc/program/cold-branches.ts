// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { localGet as get } from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  isLocalAccess,
  rewriteChildren,
  walkChildren,
  walkInstructionDag,
  withBody,
} from "../../../wasm/model/instruction-walk.js";
import { I31_DIFFERENCE_MISS } from "../../../shared/contracts/dynamic-operator-helpers.js";
import { atPosition, SOURCE_POS, type SourcePos, type ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import { callersOf, contains, seek } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { remapReceiverLocals } from "./receiver-arguments.js";
import { projectionRewriter } from "./closed-projection.js";

const BRANCHES = seek(["if"]);
const THROWS = seek(["throw"]);

type Choice = Extract<NeutralInstr, { op: "if" }>;
interface Arm {
  args: NeutralInstr[];
  params: ValType[];
  body: NeutralInstr[];
  locals?: WasmFunction<NeutralInstr>["locals"];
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

// Preserve sharing and stack safety even if the original method is deeply nested.
function replaceArms(
  fn: WasmFunction<NeutralInstr>,
  sites: Map<Choice, NeutralInstr[]>,
  side: "then" | "else",
): WasmFunction<NeutralInstr> {
  const rewrite = projectionRewriter(BRANCHES, (ops, child) =>
    ops.map((op) => {
      const replacement = op.op === "if" && sites.get(op);
      if (op.op !== "if" || !replacement) return rewriteChildren(op, child);
      return side === "then"
        ? { ...op, then: replacement, else: op.else && child(op.else) }
        : { ...op, then: child(op.then), else: replacement };
    }),
  );
  return withBody(fn, rewrite(fn.body));
}

function collect(mod: PhysicalModuleStorage<NeutralInstr>, entries: ReturnType<typeof indexPhysicalTypes>["entries"]) {
  const groups = new Map<string, { arm: Arm; sites: Site[] }>();
  for (const [index, fn] of mod.functions.entries()) {
    const sig = entries[fn.typeIdx]?.definition;
    // An arm is only moved if it throws.
    if (sig?.kind !== "func" || !contains(fn.body, THROWS)) continue;
    const choices = new Set<Choice>();
    const uses = new Map<number, number>();
    walkInstructionDag(fn.body, (op) => {
      if (isLocalAccess(op)) uses.set(op.index, (uses.get(op.index) ?? 0) + 1);
      if (
        op.op === "if" &&
        op.blockType.kind === "val" &&
        op.blockType.type.kind === "anyref" &&
        op.else?.[0]?.op === "local.get" &&
        op.else[1]?.op === "call" &&
        op.else[2]?.op === "if"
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
function survivingSites(
  mod: PhysicalModuleStorage<NeutralInstr>,
  groups: ReturnType<typeof collect>,
  side: "then" | "else",
) {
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
          const other = side === "then" ? site.branch.else : site.branch.then;
          if (other) lists.add(other);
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
  return outlineGroups(mod, collect(mod, entries), entries.length, "__cold_write_", { kind: "anyref" });
}

/** Code that several places share comes from none of them; the call at each place keeps the place. */
const shared = (ops: readonly NeutralInstr[]): NeutralInstr[] =>
  ops.map((op) => rewriteChildren({ ...op, [SOURCE_POS]: undefined }, shared));

function firstPosition(ops: readonly NeutralInstr[]): SourcePos | undefined {
  let position: SourcePos | undefined;
  walkInstructionDag(ops, (op) => void (position ??= op[SOURCE_POS]));
  return position;
}

function outlineGroups<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  groups: ReturnType<typeof collect>,
  nextType: number,
  name: string,
  result: ValType,
  side: "then" | "else" = "else",
): M {
  const types = [...mod.types];
  const functions = [...mod.functions];
  const edits = new Map<number, Map<Choice, NeutralInstr[]>>();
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
      body: shared(arm.body),
    });
    for (const { index, branch, args } of sites) {
      const changes = edits.get(index) ?? new Map<Choice, NeutralInstr[]>();
      const call = atPosition<NeutralInstr>({ op: "call", funcIdx }, firstPosition(branch[side]!));
      changes.set(branch, [...args, call]);
      edits.set(index, changes);
    }
  }
  if (!edits.size) return mod;
  for (const [index, changes] of edits) functions[index] = replaceArms(functions[index]!, changes, side);
  return { ...mod, functions, types };
}

const signedTests = new Set(["i32.lt_s", "i32.le_s", "i32.gt_s", "i32.ge_s"]);

function relationalInputs(ops: NeutralInstr[], at: number, probe: (op?: NeutralInstr) => boolean) {
  if (at < 7) return;
  const branch = ops[at];
  if (branch?.op !== "if" || branch.blockType.kind !== "val" || branch.blockType.type.kind !== "i32") return;
  const [lhs, rhs, call, save, read, miss, ne] = ops.slice(at - 7, at);
  const [answer, zero, sign] = branch.then;
  if (
    lhs?.op === "local.get" &&
    rhs?.op === "local.get" &&
    lhs.index !== rhs.index &&
    probe(call) &&
    save?.op === "local.set" &&
    save.index !== lhs.index &&
    save.index !== rhs.index &&
    read?.op === "local.get" &&
    read.index === save.index &&
    miss?.op === "i32.const" &&
    miss.value === I31_DIFFERENCE_MISS &&
    ne?.op === "i32.ne" &&
    branch.then.length === 3 &&
    answer?.op === "local.get" &&
    answer.index === save.index &&
    zero?.op === "i32.const" &&
    zero.value === 0 &&
    sign &&
    signedTests.has(sign.op)
  )
    return { branch, inputs: [lhs.index, rhs.index] };
}

// Cold scratch must start initialized along every path that reads it and have
// no occurrence outside the private arm. Only read-only inputs can enter.
function closedArm(
  fn: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  arm: NeutralInstr[],
  inputs: number[],
  uses: Map<number, number>,
  parents: Map<NeutralInstr[], number>,
): Arm | undefined {
  const scratch = new Map<number, number>();
  const counts = new Map<number, number>();
  const locals: WasmFunction<NeutralInstr>["locals"] = [];
  let size = 0;
  function verify(ops: NeutralInstr[], initialized: Set<number>, depth: number): boolean {
    if (depth > 32 || parents.get(ops) !== 1) return false;
    for (const op of ops) {
      if (++size > 1600) return false;
      if (isLocalAccess(op)) {
        counts.set(op.index, (counts.get(op.index) ?? 0) + 1);
        if (op.op === "local.get") {
          if (!initialized.has(op.index)) return false;
        } else {
          const local = fn.locals[op.index - sig.params.length];
          if (!local || inputs.includes(op.index)) return false;
          if (!scratch.has(op.index)) {
            scratch.set(op.index, inputs.length + locals.length);
            locals.push({ name: "scratch_" + locals.length, type: local.type });
          }
          initialized.add(op.index);
        }
      }
      switch (op.op) {
        case "br":
        case "br_if":
        case "br_on_non_null":
        case "br_table":
        case "return":
        case "return_call":
        case "function.tail_call":
        case "loop":
        case "try_table":
        case "rethrow":
        case "end":
          return false;
      }
      let nested = true;
      walkChildren(op, (child) => {
        if (nested) nested = verify(child, new Set(initialized), depth + 1);
      });
      if (!nested) return false;
    }
    return true;
  }
  if (!verify(arm, new Set(inputs), 0) || size < 80) return;
  if ([...scratch.keys()].some((local) => uses.get(local) !== counts.get(local))) return;
  const params = inputs.map((i) => sig.params[i] ?? fn.locals[i - sig.params.length]?.type);
  if (!params.every((t) => t?.kind === "anyref")) return;
  const map = new Map([...scratch, ...inputs.map((local, i) => [local, i] as const)]);
  return { args: inputs.map(get), params, body: remapReceiverLocals(arm, (i) => map.get(i)!), locals };
}

/** Keep all coercions in their existing order, sharing only identical
 * fallback bodies behind the exact native i31 difference test. */
export function outlineRelationalMissArms<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  probe: number | undefined,
): M {
  return outlineCheckedArms(mod, probe, "else", "__module_cold_chunk_relational_", { kind: "i32" }, relationalInputs);
}

/** Keep the identity test, singleton resolution and general call in the
 * caller. Share large builtin implementations with one read-only receiver. */
export function outlineBuiltinArms<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  identity: number | undefined,
): M {
  return outlineCheckedArms(
    mod,
    identity,
    "then",
    "__module_cold_chunk_builtin_",
    { kind: "anyref" },
    (ops, at, matches) => {
      const branch = ops[at];
      if (
        branch?.op !== "if" ||
        branch.blockType.kind !== "val" ||
        branch.blockType.type.kind !== "anyref" ||
        !branch.else ||
        !matches(ops[at - 1])
      )
        return;
      const receiver = branch.then[0];
      if (receiver?.op === "local.get") return { branch, inputs: [receiver.index] };
    },
  );
}

function outlineCheckedArms<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  probe: number | undefined,
  side: "then" | "else",
  name: string,
  result: ValType,
  match: typeof relationalInputs,
): M {
  if (probe === undefined || mod.imports.length) return mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  const call = directCallMatcher(mod);
  const probes = callersOf(mod, [probe]);
  const groups: ReturnType<typeof collect> = new Map();
  for (const [index, fn] of mod.functions.entries()) {
    const sig = entries[fn.typeIdx]?.definition;
    if (sig?.kind !== "func" || !probes(fn.body)) continue;
    const uses = new Map<number, number>();
    const parents = new Map<NeutralInstr[], number>();
    const sites = new Map<Choice, number>();
    const blocked = new Set<Choice>();
    const insideHandler = new WeakSet<NeutralInstr[]>();
    const lists = new Set([fn.body]);
    const candidates: NonNullable<ReturnType<typeof relationalInputs>>[] = [];
    for (const ops of lists) {
      for (const [at, op] of ops.entries()) {
        if (isLocalAccess(op)) uses.set(op.index, (uses.get(op.index) ?? 0) + 1);
        if (op.op === "try_table")
          walkChildren(op, (child) => {
            walkInstructionDag(
              child,
              (inner) => {
                if (inner.op === "if") blocked.add(inner);
              },
              insideHandler,
            );
          });
        walkChildren(op, (child) => {
          lists.add(child);
          parents.set(child, (parents.get(child) ?? 0) + 1);
        });
        if (op.op !== "if") continue;
        sites.set(op, (sites.get(op) ?? 0) + 1);
        const site = match(ops, at, (instr) => call(instr, probe));
        if (site) candidates.push(site);
      }
    }
    for (const { branch, inputs } of candidates) {
      if (!branch.else || blocked.has(branch) || sites.get(branch) !== 1) continue;
      const arm = closedArm(fn, sig, branch[side]!, inputs, uses, parents);
      if (!arm) continue;
      const key = JSON.stringify([arm.params, arm.locals, arm.body], (_, value) =>
        typeof value === "bigint"
          ? { bigint: String(value) }
          : typeof value === "number" && (!Number.isFinite(value) || Object.is(value, -0))
            ? { number: Object.is(value, -0) ? "-0" : String(value) }
            : value,
      );
      const group = groups.get(key) ?? { arm, sites: [] };
      group.sites.push({ index, branch, args: arm.args });
      groups.set(key, group);
    }
  }
  return outlineGroups(mod, groups, entries.length, name, result, side);
}

interface ThrowSite {
  readonly functionIndex: number;
  readonly ops: NeutralInstr[];
  readonly from: number;
  readonly end: number;
  readonly args: NeutralInstr[];
}
interface ThrowGroups {
  readonly params: ValType[];
  readonly expression: NeutralInstr[];
  bytesRemoved: number;
  readonly sites: ThrowSite[];
}
const indexBytes = (i: number) => (i < 128 ? 1 : i < 16384 ? 2 : i < 2097152 ? 3 : i < 268435456 ? 4 : 5);

const immutableMessage = (
  mod: PhysicalModuleStorage<NeutralInstr>,
  op: NeutralInstr | undefined,
): op is Extract<NeutralInstr, { op: "global.get" }> =>
  op?.op === "global.get" && mod.globals[op.index]?.mutable === false;

function branchMessage(
  mod: PhysicalModuleStorage<NeutralInstr>,
  ops: NeutralInstr[] | undefined,
  construct: (op: NeutralInstr | undefined) => boolean,
  tag: number,
) {
  if (!ops) return;
  const [message, call, raise, padding] = ops;
  if (
    immutableMessage(mod, message) &&
    construct(call) &&
    raise?.op === "throw" &&
    raise.tagIdx === tag &&
    (ops.length === 3 ||
      (ops.length === 4 && (padding?.op === "unreachable" || padding?.op === "call" || padding?.op === "object.null")))
  )
    return message;
}

function throwMessage(
  mod: PhysicalModuleStorage<NeutralInstr>,
  sig: FuncTypeDef,
  fn: WasmFunction<NeutralInstr>,
  ops: NeutralInstr[],
  end: number,
) {
  const immutable = (op: NeutralInstr | undefined) => immutableMessage(mod, op);
  const flag = (op: NeutralInstr | undefined): op is Extract<NeutralInstr, { op: "local.get" }> =>
    op?.op === "local.get" && (sig.params[op.index] ?? fn.locals[op.index - sig.params.length]?.type)?.kind === "i32";
  const message = ops[end - 1];
  if (immutable(message)) {
    return { from: end - 1, args: [], params: [], expression: [message], bytes: 1 + indexBytes(message.index) };
  }
  // Before Binaryen, reference selection is still commonly a typed if.
  const read = ops[end - 2];
  if (
    message?.op === "if" &&
    message.blockType.kind === "val" &&
    flag(read) &&
    message.then.length === 1 &&
    message.else?.length === 1 &&
    immutable(message.then[0]) &&
    immutable(message.else[0])
  ) {
    return {
      from: end - 2,
      args: [read],
      params: [{ kind: "i32" } as const],
      expression: [get(0), message],
      bytes: 9 + indexBytes(message.then[0].index) + indexBytes(message.else[0].index) + indexBytes(read.index),
    };
  }
  const [yes, no, condition] = ops.slice(end - 4, end - 1);
  if (message?.op === "select" && immutable(yes) && immutable(no) && flag(condition)) {
    return {
      from: end - 4,
      args: [condition],
      params: [{ kind: "i32" } as const],
      expression: [yes, no, get(0), message],
      bytes: 4 + indexBytes(yes.index) + indexBytes(no.index) + indexBytes(condition.index),
    };
  }
}

/** A call stays beneath the original handler, with the original constructor,
 * payload and tag. In the general case even the message evaluation stays in
 * the caller. Only immutable reads may move through the new call boundary. */
export function outlineTypeErrorThrows<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  resource: InvocationContextSlots["typeError"],
): M {
  if (!resource || mod.imports.length) return mod;
  const entries = indexPhysicalTypes(mod.types).entries;
  const ctor = physicalFunctionIndex(mod, resource.construct);
  const ctorType = entries[mod.functions[ctor]?.typeIdx ?? -1]?.definition;
  if (ctorType?.kind !== "func" || ctorType.params.length !== 1 || ctorType.results.length !== 1) return mod;
  const match = directCallMatcher(mod);
  const groups = new Map<string, ThrowGroups>();
  function record(site: ThrowSite, params: ValType[], expression: NeutralInstr[], fullBytes: number) {
    const key = JSON.stringify(expression);
    let group = groups.get(key);
    if (!group) {
      group = { params, expression, sites: [], bytesRemoved: 0 };
      groups.set(key, group);
    }
    const argumentBytes = site.args.reduce(
      (sum, op) => sum + (op.op === "local.get" || op.op === "global.get" ? 1 + indexBytes(op.index) : 0),
      0,
    );
    group.bytesRemoved += fullBytes - argumentBytes;
    group.sites.push(site);
  }
  const constructs = (op: NeutralInstr | undefined) => match(op, ctor);
  const callsConstructor = callersOf(mod, [ctor]);
  const callAndThrow = 2 + indexBytes(ctor) + indexBytes(resource.tag);
  for (const [functionIndex, fn] of mod.functions.entries()) {
    const sig = entries[fn.typeIdx]?.definition;
    if (sig?.kind !== "func" || !callsConstructor(fn.body)) continue;
    const lists = new Set([fn.body]);
    for (const ops of lists) {
      for (const [end, op] of ops.entries()) {
        // Binaryen typically combines these sibling throws into a single
        // reference select. Share them before that rewrite, passing only
        // immutable messages after the caller has evaluated the condition.
        if (op.op === "if" && op.blockType.kind !== "type") {
          const yes = branchMessage(mod, op.then, constructs, resource.tag);
          const no = branchMessage(mod, op.else, constructs, resource.tag);
          if (yes && no) {
            const messageType = ctorType.params[0]!;
            const condition = { kind: "i32" } as const;
            record(
              { functionIndex, ops, from: end, end: end + 1, args: [yes, no] },
              [condition, messageType, messageType],
              [get(0), { op: "if", blockType: { kind: "val", type: messageType }, then: [get(1)], else: [get(2)] }],
              6 + 2 * callAndThrow + indexBytes(yes.index) + indexBytes(no.index),
            );
            continue;
          }
        }
        walkChildren(op, (child) => lists.add(child));
        const construct = ops[end - 1];
        if (op.op !== "throw" || op.tagIdx !== resource.tag || !match(construct, ctor)) continue;
        const message = throwMessage(mod, sig, fn, ops, end - 1);
        const expression = message?.expression ?? [get(0)];
        const params = message?.params ?? ctorType.params;
        const args = message?.args ?? [];
        record(
          { functionIndex, ops, from: message?.from ?? end - 1, end: end + 1, args },
          params,
          expression,
          callAndThrow + (message?.bytes ?? 0),
        );
      }
    }
  }
  const functions = [...mod.functions];
  const types = [...mod.types];
  let nextType = entries.length;
  const signatures = new Map<string, number>();
  const edits = new Map<number, Map<NeutralInstr[], Map<number, { end: number; body: NeutralInstr[] }>>>();
  for (const { expression, params, sites, bytesRemoved } of groups.values()) {
    const funcIdx = functions.length;
    // Account for the new call and unreachable at every site and leave a
    // conservative margin for helper/type/code records and instruction bytes.
    if (sites.length < 2 || bytesRemoved - sites.length * (2 + indexBytes(funcIdx)) < 18 + expression.length * 3)
      continue;
    const key = JSON.stringify(params);
    let typeIdx = signatures.get(key);
    if (typeIdx === undefined) {
      typeIdx = nextType++;
      signatures.set(key, typeIdx);
      types.push({ kind: "func", params, results: [] });
    }
    functions.push({
      name: "__module_cold_chunk_throw_" + (funcIdx - mod.functions.length),
      typeIdx,
      exported: false,
      locals: [],
      body: [...shared(expression), { op: "call", funcIdx: ctor }, { op: "throw", tagIdx: resource.tag }],
    });
    for (const { functionIndex, ops, from, end, args } of sites) {
      const lists = edits.get(functionIndex) ?? new Map();
      const offsets = lists.get(ops) ?? new Map();
      const call = atPosition<NeutralInstr>({ op: "call", funcIdx }, ops[end - 1]![SOURCE_POS]);
      offsets.set(from, { end, body: [...args, call, { op: "unreachable" }] });
      lists.set(ops, offsets);
      edits.set(functionIndex, lists);
    }
  }
  if (!edits.size) return mod;
  for (const [index, changes] of edits) {
    const fn = functions[index]!;
    const rewrite = projectionRewriter(THROWS, (ops, child) => {
      const out: NeutralInstr[] = [];
      const offsets = changes.get(ops);
      for (let i = 0; i < ops.length; ) {
        const edit = offsets?.get(i);
        if (edit) {
          out.push(...edit.body);
          i = edit.end;
        } else out.push(rewriteChildren(ops[i++]!, child));
      }
      return out;
    });
    functions[index] = withBody(fn, rewrite(fn.body));
  }
  return { ...mod, functions, types };
}
