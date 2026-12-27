// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { BUILTIN_REALM_INITIALIZED as ready } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { i32Const as n } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import { closedScalarInterface } from "./closed-projection.js";
import {
  keptList,
  replaceChildren,
  walkInstructionDag,
  walkChildren,
  withBody,
} from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { codeRows, contains, mayContain, rowsOf, seek, siteAt, valuesIn } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

const ALLOCATIONS = seek(["record.new"]);
const GLOBAL_WRITES = seek(["global.set"]);
const BRANCHES = seek(["if"]);
const CALLS = seek(["call", "return_call"]);

const makesRecords = (body: NeutralInstr[]) => contains(body, ALLOCATIONS);

interface Realm {
  readonly state: number;
  readonly initialize: number;
}
const literal = (op: NeutralInstr | undefined, value: number) => op?.op === "i32.const" && op.value === value;
const reads = (op: NeutralInstr | undefined, state: number) => op?.op === "global.get" && op.index === state;
const writes = (op: NeutralInstr | undefined, state: number) => op?.op === "global.set" && op.index === state;

// The cache invalidations inserted between a publication constant and
// global.set must be straight-line, stack neutral and cannot call out.
function clears(ops: NeutralInstr[], state: number): boolean {
  let height = 0;
  for (const op of ops) {
    switch (op.op) {
      case "global.get":
      case "object.null":
      case "i32.const":
        height++;
        break;
      case "global.set":
        if (op.index === state) return false;
        height--;
        break;
      case "i32.add":
        if (height < 2) return false;
        height--;
        break;
      case "sequence.fill":
        height -= 4;
        break;
      case "if":
        if (op.blockType.kind !== "empty" || op.else?.length || !clears(op.then, state)) return false;
        height--;
        break;
      default:
        return false;
    }
    if (height < 0) return false;
  }
  return !height;
}

// Recognize the native try_table publication protocol in the final bodies.
// The only way into bootstrap is from zero. Reentry sees 1 and returns
// before any effect. After publishing 2 no throwing instruction can reach
// the failure handler. A failed initialization throws again on every retry.
function protocol(body: NeutralInstr[], state: number) {
  const [before, minus, eq, failed, again, live, one] = body;
  const join = body.at(-1);
  if (
    !reads(before, state) ||
    !literal(minus, -1) ||
    eq?.op !== "i32.eq" ||
    failed?.op !== "if" ||
    failed.else?.length ||
    failed.then.at(-1)?.op !== "throw" ||
    !failed.then
      .slice(0, -1)
      .every(
        (op) => op.op === "global.get" || op.op === "i32.const" || op.op === "call" || op.op === "value.from_object",
      ) ||
    !reads(again, state) ||
    live?.op !== "if" ||
    live.then.length !== 1 ||
    live.then[0]?.op !== "return" ||
    live.else?.length ||
    !literal(one, 1) ||
    !writes(body.at(-2), state) ||
    !clears(body.slice(7, -2), state) ||
    join?.op !== "block"
  )
    return false;
  const handler = join.body[0];
  const exit = join.body.at(-1);
  if (
    handler?.op !== "block" ||
    handler.body.length !== 2 ||
    !literal(join.body[1], -1) ||
    !clears(join.body.slice(2, -3), state) ||
    !writes(join.body.at(-3), state) ||
    join.body.at(-2)?.op !== "throw" ||
    exit?.op !== "br" ||
    exit.depth !== 0
  )
    return false;
  const [region, skip] = handler.body;
  if (region?.op !== "try_table" || skip?.op !== "br" || skip.depth !== 1 || !writes(region.body.at(-1), state))
    return false;
  const seed = region.body.slice(0, -1);
  let publish = seed.length - 1;
  while (publish >= 0 && !literal(seed[publish], ready)) publish--;
  if (publish < 0 || !clears(seed.slice(publish + 1), state)) return false;
  let privateState = true;
  walkInstructionDag(seed, (op) => {
    if (writes(op, state)) privateState = false;
  });
  return privateState;
}

// The fallback must be the same ordinary constructor on the same saved
// prototype. Only the authenticated empty allocation can be moved behind
// a realm condition. Initialized rows already have a dominating guard.
type Factory = Realm & {
  readonly object: number;
  readonly record: number;
  readonly createWithPrototype: number;
  readonly view?: number;
};
const factories = new WeakMap<NeutralInstr, Factory>();
export function registerRecordFactory(allocation: NeutralInstr, layout: Factory) {
  factories.set(allocation, layout);
}

export function registerReceiverFactory(allocation: NeutralInstr, layout: Factory & { view: number }) {
  factories.set(allocation, layout);
}

const receiverViewGuards = new WeakMap<NeutralInstr, { receiverType: number; viewType: number; sentinel: number }>();
const receiverViewGuardLength = 7;

/** Only an authenticated forwarded receiver/view pair supplies this guard. */
export function receiverViewRealmComparison(receiverType: number, viewType: number, sentinel: number): NeutralInstr {
  const comparison: NeutralInstr = { op: "object.same" };
  receiverViewGuards.set(comparison, { receiverType, viewType, sentinel });
  return comparison;
}

function readyReceiverViewGuard(
  mod: PhysicalModuleStorage<NeutralInstr>,
  ops: readonly NeutralInstr[],
  start: number,
  depth: number,
  accepted: ReadonlySet<number>,
): boolean {
  const comparison = ops[start + 2];
  const witness = comparison?.op === "object.same" && receiverViewGuards.get(comparison);
  if (!witness || !accepted.has(witness.receiverType)) return false;
  const sentinel = mod.globals[witness.sentinel];
  const view = ops[start];
  const checked = ops[start + 4];
  const missSentinel = ops[start + 3];
  const missNull = ops[start + 6];
  return (
    sentinel?.mutable === false &&
    sentinel.type.kind === "ref" &&
    sentinel.type.typeIdx === witness.viewType &&
    view?.op === "local.get" &&
    checked?.op === "local.get" &&
    checked.index === view.index &&
    reads(ops[start + 1], witness.sentinel) &&
    missSentinel?.op === "br_if" &&
    missSentinel.depth === depth &&
    ops[start + 5]?.op === "object.is_null" &&
    missNull?.op === "br_if" &&
    missNull.depth === depth
  );
}

// Both allocation paths must execute the very same ordinary header.
// The promoted arm may only add a private view initialized from nulls
// and globals. A shared unresolved view is never evidence of readiness.
function promotion(mod: PhysicalModuleStorage<NeutralInstr>, d: Factory) {
  const body = mod.functions[d.createWithPrototype]?.body;
  const outer = body?.[3];
  if (!body || outer?.op !== "if" || outer.else?.length || outer.blockType.kind !== "empty" || outer.then.length !== 5)
    return;
  const select = outer.then[4];
  if (
    select?.op !== "if" ||
    select.blockType.kind !== "empty" ||
    select.else?.length ||
    outer.then[3]?.op !== "i32.ge_u"
  )
    return;
  if (
    body[0]?.op !== "local.get" ||
    body[1]?.op !== "object.is_null" ||
    body[2]?.op !== "i32.eqz" ||
    outer.then[0]?.op !== "local.get" ||
    outer.then[1]?.op !== "record.get" ||
    outer.then[2]?.op !== "i32.const"
  )
    return;
  const arm = select.then;
  const make = arm.at(-2),
    table = arm.at(-3),
    base = body.at(-1);
  if (
    make?.op !== "record.new" ||
    make.type !== d.record ||
    factories.get(make) !== d ||
    arm.at(-1)?.op !== "return" ||
    base?.op !== "record.new" ||
    base.type !== d.object ||
    table?.op !== "record.new" ||
    table.type !== d.view ||
    d.view === d.record
  )
    return;
  const header = body.slice(4, -1);
  if (
    !header.length ||
    arm.length <= header.length + 3 ||
    !header.every((op, i) => {
      const other = arm[i];
      if (op.op === "if")
        return (
          other?.op === "if" &&
          op.then === other.then &&
          op.else === other.else &&
          op.then.length === 1 &&
          op.then[0]?.op === "i32.const" &&
          op.else?.length === 1 &&
          op.else[0]?.op === "i32.const"
        );
      return (
        op === other &&
        (op.op === "local.get" ||
          op.op === "i32.const" ||
          op.op === "object.is_null" ||
          op.op === "sequence.new_default")
      );
    }) ||
    !arm.slice(header.length, -3).every((op) => op.op === "global.get" || op.op === "object.null")
  )
    return;
  return select;
}

function readyTypes(mod: PhysicalModuleStorage<NeutralInstr>, candidates: ReadonlySet<Factory>) {
  if (!candidates.size) return;
  const boundary = closedScalarInterface(mod);
  if (!boundary) return;
  const ids = canonicalTypes(mod.types, new Map(), { id: 0 });
  const gates = new WeakSet<NeutralInstr>(),
    accepted = new Set<number>();
  for (const d of candidates) {
    const type = boundary.flat[d.record]?.definition;
    if (
      type?.kind !== "struct" ||
      !type.final ||
      type.superTypeIdx !== d.object ||
      ids.indexOf(ids[d.record]!) !== ids.lastIndexOf(ids[d.record]!)
    )
      continue;
    const choices = verifiedFactories(mod, d);
    if (!choices) continue;
    accepted.add(d.record);
    for (const choice of choices) gates.add(choice);
  }
  return accepted.size ? { accepted, gates } : undefined;
}

function verifiedFactories(mod: PhysicalModuleStorage<NeutralInstr>, d: Factory) {
  const { record, state } = d;
  const gates = new Set<NeutralInstr>();
  const promoted = d.view === undefined ? undefined : promotion(mod, d);
  if (d.view !== undefined && !promoted) return;
  if (promoted) {
    const shared = mod.functions.some(
      (fn, i) =>
        i !== d.createWithPrototype &&
        makesRecords(fn.body) &&
        rowsOf(fn.body, BRANCHES).some((row) => siteAt(row).op === promoted),
    );
    if (shared) return;
  }
  function factory(op: Extract<NeutralInstr, { op: "if" }>) {
    const make = op.then.at(-1),
      base = op.then[0];
    const [arg, cast, call] = op.else ?? [];
    const checked = op.then[1];
    // The early ordinary path may only bypass pure, nontrapping field
    // initializers. Keep the same prototype cast and its potential trap.
    if (
      checked?.op !== "object.as" ||
      checked.nullable ||
      checked.type !== d.object ||
      !op.then.slice(2, -1).every((v) => v.op === "i32.const" || v.op === "object.null" || v.op === "global.get")
    )
      return false;
    return (
      make?.op === "record.new" &&
      make.type === record &&
      factories.get(make) === d &&
      op.else?.length === 3 &&
      base?.op === "local.get" &&
      arg?.op === "local.get" &&
      arg.index === base.index &&
      cast?.op === "object.as" &&
      !cast.nullable &&
      cast.type === d.object &&
      call?.op === "call" &&
      physicalFunctionIndex(mod, call.funcIdx) === d.createWithPrototype
    );
  }
  // Inspect *every* context of shared arms. Only an unguarded path needs
  // inspection after a successful check (the state is absorbing).
  let valid = true;
  const noteProducer = (op: NeutralInstr) => {
    if (op.op === "record.new" && op.type === record) valid = false;
  };
  const seen = new WeakSet<NeutralInstr[]>();
  function check(ops: NeutralInstr[]) {
    // Both the producers and the gates before them hold an allocation.
    if (seen.has(ops) || !mayContain(ops, ALLOCATIONS)) return;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if (reads(op, state) && literal(ops[i + 1], ready) && ops[i + 2]?.op === "i32.ne" && ops[i + 3]?.op === "br_if")
        return;
      noteProducer(op);
      if (op === promoted) gates.add(op);
      else if (d.view === undefined && op.op === "if" && ops[i - 1]?.op === "i32.lt_u" && factory(op)) {
        gates.add(op);
        check(op.else!);
      } else walkChildren(op, check);
    }
  }
  for (const g of mod.globals) check(g.init);
  for (const e of mod.elements) check(e.offset);
  for (const [id, fn] of mod.functions.entries()) {
    if (id === d.initialize) for (const row of rowsOf(fn.body, ALLOCATIONS)) noteProducer(siteAt(row).op);
    else check(fn.body);
  }
  return valid && gates.size ? gates : undefined;
}

// Facts are ordered by implication. In particular even a successful
// initializer call need not prove Ready (reentry, including after a trap).
const Unknown = 0,
  Live = 1,
  Ready = 2;
export function carryRealmState<M extends PhysicalModuleStorage<NeutralInstr>>(
  mod: M,
  { state, initialize }: Realm,
): M {
  const g = mod.globals[state],
    init = mod.functions[initialize];
  if (
    mod.imports.length ||
    g?.type.kind !== "i32" ||
    !g.mutable ||
    g.init.length !== 1 ||
    !literal(g.init[0], 0) ||
    !init ||
    !protocol(init.body, state)
  )
    return mod;
  const index = (handle: Parameters<typeof physicalFunctionIndex>[1]) => physicalFunctionIndex(mod, handle);
  const entries = new Map<number, number>();
  const pending: number[] = [];
  const enter = (target: number, fact = Unknown) => {
    if ((entries.get(target) ?? Infinity) <= fact) return;
    entries.set(target, fact);
    pending.push(target);
  };
  for (const { desc } of mod.exports) {
    if (desc.kind === "global" && desc.index === state) return mod;
    if (desc.kind === "func") enter(index(desc.index));
  }
  if (mod.startFuncIdx !== undefined) enter(index(mod.startFuncIdx));
  for (const { funcIndices } of mod.elements) for (const handle of funcIndices) enter(index(handle));
  for (const handle of mod.declaredFuncRefs) enter(index(handle));
  const candidates = new Set<Factory>();
  const expose = (ops: NeutralInstr[]) => {
    for (const handle of valuesIn(ops)) enter(index(handle));
    for (const row of rowsOf(ops, ALLOCATIONS)) {
      const d = factories.get(siteAt(row).op);
      if (d && d.state === state && d.initialize === initialize) candidates.add(d);
    }
  };
  for (const global of mod.globals) expose(global.init);
  for (const [id, fn] of mod.functions.entries()) {
    if (fn.exported) enter(id);
    expose(fn.body);
    if (id !== initialize && rowsOf(fn.body, GLOBAL_WRITES).some((row) => codeRows().operand[row] === state))
      return mod;
  }
  const witness = readyTypes(mod, candidates);
  // No optimization of bootstrap itself. Its calls include failure paths.
  for (const row of rowsOf(init.body, CALLS)) enter(index(codeRows().operand[row]!));
  const ensures = (op: NeutralInstr | undefined) => {
    if (op?.op !== "if" || op.blockType.kind !== "empty" || op.else?.length || op.then.length !== 1) return false;
    const call = op.then[0];
    return call?.op === "call" && index(call.funcIdx) === initialize;
  };
  const guarantees = new Set([initialize]);
  for (const [i, { body }] of mod.functions.entries())
    if (reads(body[0], state) && literal(body[1], ready) && body[2]?.op === "i32.ne" && ensures(body[3]))
      guarantees.add(i);

  // The straight-line fact survives arbitrary calls. Inside nested arms
  // only inherit the enclosing fact, never transfer a new fact back out
  // across a possible branch, loop exit or exception.
  function visit(body: NeutralInstr[], entry: number, emit: boolean) {
    const memo = Array.from({ length: 3 }, () => new WeakMap<NeutralInstr[], NeutralInstr[]>());
    function scan(ops: NeutralInstr[], fact: number): NeutralInstr[] {
      if (!emit && !mayContain(ops, CALLS)) return ops;
      const seen = memo[fact]!;
      const prev = seen.get(ops);
      if (prev) return prev;
      // A shared block gets one version for each way into it, by what is known there. Only the first may be the block
      // itself: two versions without changes would look shared again to the passes behind this one. `rewriteChildren`
      // would undo that, since it compares what a list holds.
      const mayBeKept = emit && !memo.some((version) => version.has(ops));
      const out: NeutralInstr[] = [];
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        if (witness) {
          if (
            ((op.op === "object.as" && !op.nullable) ||
              (op.op === "object.is" && ops[i + 1]?.op === "i32.eqz" && ops[i + 2]?.op === "br_if")) &&
            witness.accepted.has(op.type)
          )
            fact = Ready;
          if (
            op.op === "if" &&
            (ops[i - 1]?.op === "i32.lt_u" || ops[i - 1]?.op === "i32.ge_u") &&
            witness.gates.has(op)
          ) {
            if (emit && fact !== Ready)
              out.push({ op: "global.get", index: state }, n(ready), { op: "i32.eq" }, { op: "i32.and" });
            const then = scan(op.then, Ready),
              other = op.else && scan(op.else, fact);
            if (emit) out.push({ ...op, then, ...(other && { else: other }) });
            continue;
          }
        }
        if (op.op === "call" || op.op === "return_call") {
          const id = index(op.funcIdx);
          if (!emit) enter(id, fact);
          if (guarantees.has(id)) fact = Math.max(fact, Live);
        }
        if (reads(op, state) && literal(ops[i + 1], ready)) {
          const cmp = ops[i + 2]?.op,
            next = ops[i + 3];
          if (cmp === "i32.ne" && ensures(next)) {
            if (emit && fact === Unknown) out.push(op, ops[i + 1]!, ops[i + 2]!, next!);
            i += 3;
            fact = Math.max(fact, Live);
            continue;
          }
          if (cmp === "i32.ne" || cmp === "i32.eq") {
            if (fact === Ready) {
              if (emit) out.push(n(cmp === "i32.eq" ? 1 : 0));
              i += 2;
              continue;
            }
            if (next?.op === "br_if" && cmp === "i32.ne") {
              // A pure subtype test declining to the same label already
              // excludes every pre-bootstrap receiver. Keep the type test.
              const guard = i + 4;
              if (witness && readyReceiverViewGuard(mod, ops, guard, next.depth, witness.accepted)) {
                // The authenticated relation proves the receiver subtype
                // only on the intersection of both successful checks.
                const end = guard + receiverViewGuardLength;
                if (emit) out.push(...ops.slice(guard, end));
                i = end - 1;
                fact = Ready;
                continue;
              }
              const test = ops[i + 5],
                miss = ops[i + 7];
              if (
                witness &&
                ops[i + 4]?.op === "local.get" &&
                test?.op === "object.is" &&
                witness.accepted.has(test.type) &&
                ops[i + 6]?.op === "i32.eqz" &&
                miss?.op === "br_if" &&
                miss.depth === next.depth
              ) {
                i += 3;
                continue;
              }
              fact = Ready;
            }
            if (next?.op === "if") {
              const then = scan(next.then, cmp === "i32.eq" ? Ready : fact);
              const other = next.else && scan(next.else, cmp === "i32.ne" ? Ready : fact);
              if (emit) out.push(op, ops[i + 1]!, ops[i + 2]!, { ...next, then, ...(other && { else: other }) });
              i += 3;
              continue;
            }
          }
        }
        let kept = true;
        const mapped = replaceChildren(op, (child) => {
          const version = scan(child, fact);
          kept &&= version === child;
          return version;
        });
        if (emit) out.push(kept ? op : mapped);
      }
      const version = mayBeKept ? keptList(ops, out) : out;
      seen.set(ops, version);
      return version;
    }
    return scan(body, entry);
  }
  // Each incoming edge can only weaken its callee twice. Start at every
  // public/indirect entry, including wrappers and the start function.
  while (pending.length) {
    const i = pending.pop()!;
    if (i !== initialize) visit(mod.functions[i]!.body, entries.get(i)!, false);
  }
  const functions = mod.functions.map((fn, i) => {
    const entry = entries.get(i);
    return i === initialize || (entry === undefined && !witness)
      ? fn
      : withBody(fn, visit(fn.body, entry ?? Unknown, true));
  });
  return { ...mod, functions };
}
