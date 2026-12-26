// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
  objectIs,
  objectAs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { rewriteChildren, walkChildren, walkInstructionDag, withBody } from "../../../wasm/model/instruction-walk.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr, type PlainInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import { callersOf } from "../../../wasm/physical/body-contents.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { projectionRewriter } from "./closed-projection.js";
import { matchPredicate } from "./guarded-field-predicates.js";
import { guardedBridge, type ReceiverPairTransfers, type passReceiverArguments } from "./receiver-arguments.js";
import { MIN_TYPED_HITS, type preparedGuardedCallHeat } from "./call-target-profile.js";
import { boundDescriptorRead, boundRead, literalCodeUnits } from "./receiver-written-values.js";
import { receiverViewLength, receiverViewType, type NativeReceiverSlots } from "./receiver-layout-bodies.js";

type Call = (op: NeutralInstr | undefined, fn: number) => boolean;
type Bridges = NonNullable<ReturnType<typeof passReceiverArguments>>["direct"];
type Read = NonNullable<ReturnType<typeof boundDescriptorRead>>;
type Guard = {
  wrapper: number;
  entry: number;
  inputs: number[];
  tagType: number;
  tagField: number;
  tag: number;
  self: number;
  field: number;
  fieldKey: number;
  boxed: boolean;
};
type Site = {
  ops: NeutralInstr[];
  start: number;
  end: number;
  method: NonNullable<ReturnType<typeof boundRead>>;
  methodSave: number;
  owner: Extract<NeutralInstr, { op: "global.get" }>;
  ownerSave: number;
  arg: Read;
  guard: Guard;
};

const empty = { kind: "empty" } as const;
const anyref = { kind: "anyref" } as const;
const i32 = { kind: "i32" } as const;
const val = (type: ValType) => ({ kind: "val" as const, type });
// Only the registered strict equality consumer reaches this pass. Once
// the subject is an object, equality with any other eq value is identity.
// A non-null object.is excludes both unresolved descriptors and JS null.
// Nullable casts just refine the Wasm stack and vanish under eqref projection.
const eqCarrier: NeutralInstr = { op: "object.as", type: COMPARABLE_OBJECT, nullable: true };
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const zero: NeutralInstr = { op: "i32.eqz" };
const isGet = (op: NeutralInstr | undefined, index: number) => op?.op === "local.get" && op.index === index;
const call = (funcIdx: number): PlainInstr => ({ op: "call", funcIdx });
const ret: NeutralInstr = { op: "return" };

function checkMethod(method: number, guard: Guard): NeutralInstr[] {
  return [
    get(method),
    objectIs(guard.tagType),
    zero,
    miss,
    get(method),
    objectAs(guard.tagType),
    recordGet(guard.tagType, guard.tagField),
    n(guard.tag),
    { op: "i32.ne" },
    miss,
    get(method),
    objectIs(guard.self),
    zero,
    miss,
  ];
}

function checkView(slots: NativeReceiverSlots, view: NeutralInstr, last: number): NeutralInstr[] {
  return [view, { op: "object.is_null" }, miss, view, ...receiverViewLength(slots), n(last), { op: "i32.le_u" }, miss];
}

function cachedData(
  slots: NativeReceiverSlots,
  table: NeutralInstr,
  slot: number,
  cell: number,
  value: number,
): NeutralInstr[] {
  return [
    table,
    n(slot),
    { op: "sequence.get", type: table.op === "global.get" ? slots.propMap : receiverViewType(slots) },
    tee(cell),
    { op: "object.is_null" },
    miss,
    get(cell),
    recordGet(slots.propEntry, PROP_ENTRY_FIELD.value),
    set(value),
  ];
}

function checkedWrappers(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  binder: number,
  identity: number,
  box: number,
  bridges: Bridges,
) {
  const match = directCallMatcher(mod);
  const types = indexPhysicalTypes(mod.types).entries;
  const signature = (fn: WasmFunction<NeutralInstr>) => {
    const sig = types[fn.typeIdx]?.definition;
    return sig?.kind === "func" ? sig : undefined;
  };
  const guards = new Map<number, Guard>();
  for (const [wrapper, { entry, receiver, call: at }] of bridges) {
    const fn = mod.functions[wrapper]!,
      method = mod.functions[entry]!;
    const wSig = signature(fn),
      mSig = signature(method);
    const guard = fn.body[0];
    const boxed = wSig?.results[0]?.kind === "anyref";
    if (
      !mSig ||
      !wSig ||
      wSig.params.length !== 4 ||
      wSig.results.length !== 1 ||
      (!boxed && wSig.results[0]?.kind !== "i32") ||
      guard?.op !== "block" ||
      !guardedBridge(guard, types) ||
      !match(guard.body[at], entry) ||
      guard.body.length !== at + (boxed ? 3 : 2) ||
      (boxed && !match(guard.body[at + 1], box)) ||
      guard.body.at(-1)?.op !== "return"
    )
      continue;
    const plan = matchPredicate(
      method,
      mSig,
      receiver,
      slots,
      (op) => match(op, binder),
      (op) => match(op, identity),
    );
    const [closure, castSelf, ...args] = guard.body.slice(10, at);
    const self = mSig.params[0];
    const brand = guard.body[1],
      load = guard.body[6],
      tag = guard.body[7];
    if (
      !plan ||
      args.length !== 3 ||
      mSig.params.length !== 4 ||
      !isGet(closure, 1) ||
      castSelf?.op !== "object.as" ||
      castSelf.nullable ||
      (self?.kind !== "ref" && self?.kind !== "ref_null") ||
      castSelf.type !== self.typeIdx ||
      !isGet(args[receiver - 1], 0) ||
      !isGet(args[plan.argument - 1], 2) ||
      !isGet(args.at(-1), 3) ||
      !args.every((op): op is Extract<NeutralInstr, { op: "local.get" }> => op.op === "local.get") ||
      brand?.op !== "object.is" ||
      load?.op !== "record.get" ||
      tag?.op !== "i32.const"
    )
      continue;
    guards.set(wrapper, {
      wrapper,
      entry,
      inputs: args.map((op) => op.index),
      tagType: brand.type,
      tagField: load.field,
      tag: tag.value,
      self: self.typeIdx,
      field: plan.read.slot,
      fieldKey: plan.read.key,
      boxed,
    });
  }
  return guards;
}

// A false result can skip the wrapper only after the method, argument and
// live descriptor are known. A stale view or a primitive goes to recovery.
function checkedComparison(
  slots: NativeReceiverSlots,
  guard: Guard,
  method: number,
  arg: number,
  view: NeutralInstr,
  cell: number,
  value: number,
): NeutralInstr[] {
  return [
    ...checkMethod(method, guard),
    get(arg),
    objectIs(COMPARABLE_OBJECT),
    zero,
    miss,
    ...checkView(slots, view, guard.field),
    ...cachedData(slots, view, guard.field, cell, value),
    get(value),
    objectIs(slots.object),
    zero,
    miss,
    get(value),
    eqCarrier,
    get(arg),
    eqCarrier,
    { op: "object.same" },
  ];
}

/** Enter only after evaluating method and argument. A live cache entry is a
 * data read; a cleared cache falls back before any observable field read. */
function recoveryWrapper(
  slots: NativeReceiverSlots,
  original: WasmFunction<NeutralInstr>,
  guard: Guard,
  box: number,
  hit?: number,
  registerHit?: (invoke: NeutralInstr) => void,
): WasmFunction<NeutralInstr> {
  const view = get(3);
  const cell = 4;
  const value = 5;
  const invoke = hit === undefined ? undefined : call(hit);
  if (invoke) registerHit?.(invoke);
  const equal: NeutralInstr[] =
    invoke === undefined
      ? [{ op: "br", depth: 1 }]
      : [
          get(1),
          objectAs(guard.self),
          ...guard.inputs.map(get),
          get(value),
          invoke,
          ...(guard.boxed ? [call(box)] : []),
          ret,
        ];
  return {
    ...original,
    name: original.name + "__recover_field_miss",
    exported: false,
    locals: [
      { name: "liveCell", type: { kind: "ref_null", typeIdx: slots.propEntry } },
      { name: "liveData", type: anyref },
    ],
    body: [
      {
        op: "block",
        blockType: empty,
        body: [
          ...checkedComparison(slots, guard, 1, 2, view, cell, value),
          { op: "if", blockType: empty, then: equal },
          n(0),
          ...(guard.boxed ? [call(box)] : []),
          ret,
        ],
      },
      get(0),
      get(1),
      get(2),
      get(3),
      call(guard.wrapper),
    ],
  };
}

function moduleSlot(mod: PhysicalModuleStorage<NeutralInstr>, slots: NativeReceiverSlots, read: Read) {
  if (read.view.op !== "global.get") return false;
  const vector = mod.globals[read.view.index];
  const size = vector?.init.at(-2),
    array = vector?.init.at(-1);
  return (
    vector?.mutable === false &&
    vector.type.kind === "ref" &&
    vector.type.typeIdx === slots.propMap &&
    size?.op === "i32.const" &&
    array?.op === "sequence.new" &&
    array.type === slots.propMap &&
    read.slot >= 0 &&
    read.slot < size.value
  );
}

function readSite(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: NativeReceiverSlots,
  match: Call,
  binder: number,
  moduleBinder: number,
  guards: ReadonlyMap<number, Guard>,
  ops: NeutralInstr[],
  start: number,
): Site | undefined {
  const method = boundRead(ops, start, slots, (op) => match(op, binder));
  if (!method) return;
  const [save, owner, ownerSave, receiver, actual] = ops.slice(method.end, method.end + 5);
  if (
    save?.op !== "local.set" ||
    owner?.op !== "global.get" ||
    ownerSave?.op !== "local.set" ||
    !isGet(receiver, method.receiver) ||
    !isGet(actual, save.index)
  )
    return;
  const arg = boundDescriptorRead(ops, method.end + 5, slots, (op) => match(op, moduleBinder));
  if (!arg || arg.receiver !== ownerSave.index || !moduleSlot(mod, slots, arg)) return;
  const view = ops[arg.end],
    invoke = ops[arg.end + 1];
  if (!isGet(view, method.view) || invoke?.op !== "call") return;
  const guard = guards.get(physicalFunctionIndex(mod, invoke.funcIdx));
  if (!guard) return;
  // These assignments are observable only to the caller's own locals. Keep
  // their original values, and reject aliases of any of the proved inputs.
  const locals = new Set([method.cached, save.index, ownerSave.index, arg.cached, method.receiver, method.view]);
  if (locals.size !== 6) return;
  return {
    ops,
    start,
    end: arg.end + 2,
    method,
    methodSave: save.index,
    owner,
    ownerSave: ownerSave.index,
    arg,
    guard,
  };
}

type Value = { bit?: 0 | 1; local?: number };
type Flow = { known: Map<number, 0 | 1>; stack: Value[] };
type Sites = (ops: NeutralInstr[], i: number) => Site | undefined;

function sameGroup(a: Site, b: Site) {
  return (
    a.method.view === b.method.view &&
    a.method.slot === b.method.slot &&
    a.method.key === b.method.key &&
    a.method.receiver === b.method.receiver &&
    a.guard.tagType === b.guard.tagType &&
    a.guard.tagField === b.guard.tagField &&
    a.guard.tag === b.guard.tag &&
    a.guard.self === b.guard.self &&
    a.guard.field === b.guard.field &&
    a.guard.fieldKey === b.guard.fieldKey
  );
}

function proveGroup(
  ops: NeutralInstr[],
  start: number,
  siteAt: Sites,
  shared: ReadonlySet<NeutralInstr[]>,
  truth: (o: NeutralInstr) => boolean,
  box: (o: NeutralInstr) => boolean,
) {
  let first = siteAt(ops, start);
  let at = first?.end ?? start;
  if (!first) {
    // A conditional call whose other result is the boxed value of its own
    // condition also returns false when that call is proven to miss.
    const gate = ops[start],
      select = ops[start + 1];
    const save = ops[start - 1],
      conversion = ops[start - 2],
      input = ops[start - 3];
    if (
      gate?.op !== "local.get" ||
      select?.op !== "if" ||
      select.blockType.kind !== "val" ||
      select.blockType.type.kind !== "anyref" ||
      save?.op !== "local.set" ||
      !conversion ||
      !box(conversion) ||
      !isGet(input, gate.index) ||
      select.else?.length !== 1 ||
      !isGet(select.else[0], save.index)
    )
      return;
    if (shared.has(select.then)) return;
    first = siteAt(select.then, 0);
    if (!first?.guard.boxed || first.end !== select.then.length) return;
    at = start + 2;
  }
  const firstSite = first;
  const sites = [first];
  const stable = new Set([first.method.receiver, first.method.view]);
  let budget = 160;
  const fork = (flow: Flow): Flow => ({ known: new Map(flow.known), stack: flow.stack.slice() });
  const assign = (flow: Flow, index: number, value: Value) => {
    if (stable.has(index)) return false;
    if (value.bit === undefined) flow.known.delete(index);
    else flow.known.set(index, value.bit);
    flow.stack = flow.stack.map((item) => (item.local === index ? { bit: item.bit } : item));
    return true;
  };

  function step(input: NeutralInstr[], i: number, flow: Flow): number | undefined {
    if (--budget < 0) return;
    const site = siteAt(input, i);
    if (site) {
      if (!sameGroup(firstSite, site) || sites.length === 4) return;
      sites.push(site);
      for (const local of [site.method.cached, site.methodSave, site.ownerSave, site.arg.cached])
        if (!assign(flow, local, {})) return;
      flow.stack.push({ bit: 0 });
      return site.end;
    }
    const op = input[i]!;
    if (op.op === "local.get") flow.stack.push({ bit: flow.known.get(op.index), local: op.index });
    else if (op.op === "local.set" || op.op === "local.tee") {
      const value = flow.stack.pop();
      if (!value || !assign(flow, op.index, value)) return;
      if (op.op === "local.tee") flow.stack.push({ bit: value.bit, local: op.index });
    } else if (op.op === "i32.const") flow.stack.push({ bit: op.value === 0 ? 0 : 1 });
    else if (truth(op) || box(op) || op.op === "i32.eqz") {
      const value = flow.stack.pop();
      if (!value) return;
      flow.stack.push({ bit: op.op === "i32.eqz" && value.bit !== undefined ? (value.bit === 0 ? 1 : 0) : value.bit });
    } else if (
      (op.op === "if" && (op.blockType.kind === "empty" || op.blockType.kind === "val")) ||
      (op.op === "block" && op.blockType.kind === "empty")
    ) {
      // A plain block takes no condition or operands. Its one arm shares
      // the same effect and stack checks as a known-taken branch.
      const cond: Value | undefined = op.op === "if" ? flow.stack.pop() : { bit: 1 };
      if (!cond) return;
      const run = (arm: NeutralInstr[], bit: 0 | 1) => {
        if (shared.has(arm)) return;
        const part: Flow = { known: new Map(flow.known), stack: [] };
        if (cond.local !== undefined) part.known.set(cond.local, bit);
        for (let j = 0; j < arm.length; ) {
          const end = step(arm, j, part);
          if (end === undefined) return;
          if (sites.length === 4) return part;
          j = end;
        }
        if (part.stack.length === Number(op.blockType.kind === "val")) return part;
      };
      const count = sites.length;
      const left = cond.bit !== 0 ? run(op.op === "block" ? op.body : op.then, 1) : undefined;
      if (sites.length === 4) return i + 1;
      if (!left) sites.length = count;
      const right = op.op === "if" && cond.bit !== 1 ? run(op.else ?? [], 0) : undefined;
      if (sites.length === 4) return i + 1;
      if ((cond.bit !== 0 && !left) || (cond.bit !== 1 && !right)) return;
      const selected = (left ?? right)!;
      if (left && right) {
        for (const [k, v] of left.known) if (right.known.get(k) !== v) left.known.delete(k);
        if (left.stack[0]?.bit !== right.stack[0]?.bit) selected.stack[0] = {};
      }
      flow.known = selected.known;
      // Writes in either branch may change a local supplied on the outer stack.
      flow.stack = flow.stack.map(({ bit }) => ({ bit }));
      if (op.blockType.kind === "val") flow.stack.push({ bit: selected.stack[0]?.bit });
    } else return;
    return i + 1;
  }
  let flow: Flow = { known: new Map(), stack: [{ bit: 0 }] };
  let end = at;
  while (at < ops.length && sites.length < 4) {
    const next = fork(flow);
    const count = sites.length;
    const nextAt = step(ops, at, next);
    if (nextAt === undefined) {
      sites.length = count;
      break;
    }
    if (sites.length > count) end = nextAt;
    at = nextAt;
    flow = next;
  }
  if (sites.length >= 2) return { sites, end };
}

// A child buffer can be shared by paths not covered by the same prefix.
function sharedBranches(body: NeutralInstr[]) {
  const shared = new Set<NeutralInstr[]>();
  const seen = new Set([body]);
  for (const ops of seen)
    for (const op of ops)
      walkChildren(op, (child) => {
        if (seen.has(child)) shared.add(child);
        seen.add(child);
      });
  for (const ops of shared) for (const op of ops) walkChildren(op, (child) => shared.add(child));
  return shared;
}

// For a single hot predicate, preserve both evaluated values on every
// miss. The binder may call JS, so load the subject only after the argument.
function inlineFalseExits(
  mod: PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
  slots: NativeReceiverSlots,
  guards: ReadonlyMap<number, Guard>,
  siteAt: Sites,
  heat: ReturnType<typeof preparedGuardedCallHeat>,
) {
  const methods = mod.invocationContext?.sourceMethods;
  if (!methods || !heat?.size) return;
  const units = new Map(methods.targets.map((t) => [physicalFunctionIndex(mod, t.handle), t.unitId]));
  const types = indexPhysicalTypes(mod.types).entries;
  const guarded = callersOf(mod, guards);
  const candidates: { fn: number; site: Site; hits: number }[] = [];
  for (const [index, fn] of mod.functions.entries()) {
    if (!guarded(fn.body)) continue;
    const hot = new Map<NeutralInstr, number>();
    walkInstructionDag(fn.body, (op) => {
      if (op.op !== "call" || !op.callTargetProfile) return;
      const guard = guards.get(physicalFunctionIndex(mod, op.funcIdx));
      if (!guard || guard.boxed || guard.field < 0) return;
      const target = units.get(guard.tag);
      const { unitId, value } = op.callTargetProfile;
      const edge = target && heat.get(unitId)?.get(value)?.get(target);
      if (!edge || edge.hits < MIN_TYPED_HITS || edge.falseExitReadKey === undefined) return;
      const key = edge.falseExitReadKey;
      const chars = literalCodeUnits(mod, guard.fieldKey, slots.hashedString);
      if (chars && chars.length === key.length && chars.every((c, i) => c === key.charCodeAt(i)))
        hot.set(op, edge.hits);
    });
    if (!hot.size) continue;
    const shared = sharedBranches(fn.body);
    const all = new Set([fn.body]);
    for (const ops of all) {
      if (shared.has(ops)) continue;
      for (const [i, op] of ops.entries()) {
        walkChildren(op, (child) => all.add(child));
        if (op.op !== "local.get") continue;
        const site = siteAt(ops, i);
        const hits = site && hot.get(ops[site.end - 1]!);
        if (site && hits) candidates.push({ fn: index, site, hits });
      }
    }
  }
  // Limit static expansion independently of the unprofiled top-level groups.
  const selected = new Map<number, Map<NeutralInstr[], Map<number, Site>>>();
  for (const { fn, site } of candidates.sort((a, b) => b.hits - a.hits).slice(0, 8)) {
    const bodies = selected.get(fn) ?? new Map<NeutralInstr[], Map<number, Site>>();
    const sites = bodies.get(site.ops) ?? new Map<number, Site>();
    sites.set(site.start, site);
    bodies.set(site.ops, sites);
    selected.set(fn, bodies);
  }
  for (const [index, bodies] of selected) {
    const fn = mod.functions[index]!;
    const sig = types[fn.typeIdx]?.definition;
    if (sig?.kind !== "func") continue;
    const locals = [...fn.locals];
    const local = (name: string, type: ValType) => sig.params.length + locals.push({ name, type }) - 1;
    const arg = local("exitArgument", anyref),
      cell = local("exitCell", { kind: "ref_null", typeIdx: slots.propEntry }),
      value = local("exitValue", anyref);
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
      const cached = memo.get(ops);
      if (cached) return cached;
      const out: NeutralInstr[] = [];
      memo.set(ops, out);
      for (let i = 0; i < ops.length; i++) {
        const site = bodies.get(ops)?.get(i);
        if (!site) {
          out.push(rewriteChildren(ops[i]!, rewrite));
          continue;
        }
        // readSite proved the two omitted pushes are plain local reads
        // distinct from both scratch locals and from the argument owner.
        const view = get(site.method.view);
        out.push(...ops.slice(i, site.method.end + 3), ...ops.slice(site.method.end + 5, site.arg.end), set(arg), {
          op: "block",
          blockType: val(i32),
          body: [
            {
              op: "block",
              blockType: empty,
              body: [
                ...checkedComparison(slots, site.guard, site.methodSave, arg, view, cell, value),
                miss,
                n(0),
                { op: "br", depth: 1 },
              ],
            },
            get(site.method.receiver),
            get(site.methodSave),
            get(arg),
            view,
            ops[site.end - 1]!,
          ],
        });
        i = site.end - 1;
      }
      return out;
    }
    mod.functions[index] = { ...fn, locals, body: rewrite(fn.body) };
  }
}

/** Only checked data reads can contribute a miss. The original CFG still
 * sequences the sites and their continuations on both paths. */
export function groupGuardedFieldMisses(
  mod: PhysicalModuleStorage<NeutralInstr> & { invocationContext?: InvocationContextSlots },
  slots: NativeReceiverSlots,
  binder: number,
  moduleBinder: number,
  identity: number,
  boolean: NonNullable<InvocationContextSlots["booleanDemand"]>,
  bridges: Bridges,
  heat?: ReturnType<typeof preparedGuardedCallHeat>,
  pairTransfers?: ReceiverPairTransfers,
) {
  const match = directCallMatcher(mod);
  const check = physicalFunctionIndex(mod, boolean.check),
    box = physicalFunctionIndex(mod, boolean.box);
  const guards = checkedWrappers(mod, slots, binder, identity, box, bridges);
  if (!guards.size) return;
  const types = indexPhysicalTypes(mod.types).entries;
  const siteAt: Sites = (ops, start) => readSite(mod, slots, match, binder, moduleBinder, guards, ops, start);
  const recoveries = new Map<number, { index: number; original: WasmFunction<NeutralInstr>; guard: Guard }>();
  const recovery = (guard: Guard) => {
    let adapter = recoveries.get(guard.wrapper);
    if (!adapter) {
      const original = mod.functions[guard.wrapper]!;
      const recovered = recoveryWrapper(slots, original, guard, box);
      const index = mod.functions.push(recovered) - 1;
      pairTransfers?.inherit(guard.wrapper, index);
      pairTransfers?.forward(index, recovered.body.at(-1));
      adapter = { index, original, guard };
      recoveries.set(guard.wrapper, adapter);
    }
    return adapter.index;
  };
  const guarded = callersOf(mod, guards);
  const sharedHits: { body: NeutralInstr[]; guard: Guard; method: number; inputs: number[]; subject: number }[] = [];
  for (const [index, fn] of mod.functions.slice().entries()) {
    if (!guarded(fn.body)) continue;
    let calls = 0;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "call" && guards.has(physicalFunctionIndex(mod, op.funcIdx))) calls++;
    });
    const sig = types[fn.typeIdx]?.definition;
    if (calls < 2 || sig?.kind !== "func") continue;

    const shared = sharedBranches(fn.body);
    let selected: { start: number; group: NonNullable<ReturnType<typeof proveGroup>> } | undefined;
    for (let start = 0; start < fn.body.length; start++) {
      if (fn.body[start]?.op !== "local.get") continue;
      const group = proveGroup(
        fn.body,
        start,
        siteAt,
        shared,
        (op) => match(op, check),
        (op) => match(op, box),
      );
      if (!group || group.sites.length <= (selected?.group.sites.length ?? 0)) continue;
      selected = { start, group };
      if (group.sites.length === 4) break;
    }
    if (!selected) continue;
    const { start, group } = selected;
    const first = group.sites[0]!;
    const guard = first.guard;
    if (first.method.slot < 0 || guard.field < 0) continue;
    const locals = [...fn.locals];
    const local = (name: string, type: ValType) => sig.params.length + locals.push({ name, type }) - 1;
    const proven = local("fieldMissGroup", i32);
    const method = local("fieldMissMethod", anyref);
    const subject = local("fieldMissSubject", anyref);
    const argument = local("fieldMissArgument", anyref);
    const cell = local("fieldMissCell", { kind: "ref_null", typeIdx: slots.propEntry });
    const view = get(first.method.view);
    const cached = (table: NeutralInstr, slot: number, save: number) => cachedData(slots, table, slot, cell, save);
    const clear = [n(0), set(proven)];
    const precheck: NeutralInstr = {
      op: "block",
      blockType: empty,
      body: [
        ...checkView(slots, view, Math.max(first.method.slot, guard.field)),
        ...cached(view, first.method.slot, method),
        ...checkMethod(method, guard),
        ...cached(view, guard.field, subject),
        get(subject),
        objectIs(slots.object),
        zero,
        miss,
        n(1),
        set(proven),
      ],
    };
    const sites = new Map<NeutralInstr[], Map<number, Site>>();
    for (const site of group.sites) {
      const offsets = sites.get(site.ops) ?? new Map();
      offsets.set(site.start, site);
      sites.set(site.ops, offsets);
    }
    const rewrite = (ops: NeutralInstr[], begin = 0, end = ops.length) => {
      const body: NeutralInstr[] = [];
      for (let i = begin; i < end; i++) {
        const site = sites.get(ops)?.get(i);
        if (!site) {
          body.push(rewriteChildren(ops[i]!, (child) => rewrite(child)));
          continue;
        }
        const original = ops.slice(i, site.end);
        const falseResult = site.guard.boxed ? [n(0), call(box)] : [n(0)];
        const result = val(site.guard.boxed ? anyref : i32);
        const inputs = [site.method.receiver, method, argument, site.method.view];
        const checkedHit = call(site.guard.wrapper);
        pairTransfers?.redirect(original.at(-1), checkedHit);
        const hit = [...inputs.map(get), checkedHit];
        const recoveryCall = call(recovery(site.guard));
        pairTransfers?.redirect(original.at(-1), recoveryCall);
        sharedHits.push({ body: hit, guard: site.guard, method, inputs, subject });
        body.push({
          op: "block",
          blockType: result,
          body: [
            {
              op: "block",
              blockType: empty,
              body: [
                get(proven),
                zero,
                miss,
                // Do not probe a later argument before observing this site's
                // actual control-flow edge. Only a pure miss retains the proof.
                ...cached(site.arg.view, site.arg.slot, argument),
                get(argument),
                objectIs(COMPARABLE_OBJECT),
                zero,
                miss,
                get(method),
                tee(site.method.cached),
                set(site.methodSave),
                site.owner,
                set(site.ownerSave),
                get(argument),
                set(site.arg.cached),
                get(subject),
                eqCarrier,
                get(argument),
                eqCarrier,
                { op: "object.same" },
                {
                  op: "if",
                  blockType: result,
                  then: [...clear, { op: "block", blockType: result, body: hit }],
                  else: falseResult,
                },
                { op: "br", depth: 1 },
              ],
            },
            // Disabling the group before the original lookup keeps this
            // proof dead across getters, callbacks and any resulting joins.
            ...clear,
            ...original.slice(0, -1),
            recoveryCall,
          ],
        });
        i = site.end - 1;
      }
      return body;
    };
    mod.functions[index] = {
      ...fn,
      locals,
      body: [
        ...fn.body.slice(0, start),
        ...clear,
        precheck,
        ...rewrite(fn.body, start, group.end),
        ...fn.body.slice(group.end),
      ],
    };
  }
  inlineFalseExits(mod, slots, guards, siteAt, heat);
  if (!recoveries.size) return;
  // When the individual predicate pass has shared the effectful hit, reuse
  // it here too. The non-null data value is exactly its original scratch.
  return (hits: readonly { original: number; hit: number }[]) => {
    const shared = new Map(hits.map(({ original, hit }) => [original, hit]));
    const sharing = new Map<NeutralInstr[], NeutralInstr[]>();
    for (const { body, guard, method, inputs, subject } of sharedHits) {
      const hit = shared.get(guard.entry);
      if (hit === undefined) continue;
      const invoke = call(hit);
      pairTransfers?.redirect(body.at(-1), invoke, [1, ...guard.inputs]);
      sharing.set(body, [
        get(method),
        objectAs(guard.self),
        ...guard.inputs.map((i) => get(inputs[i]!)),
        get(subject),
        invoke,
        ...(guard.boxed ? [call(box)] : []),
      ]);
    }
    const rewrite = projectionRewriter((ops, child) => sharing.get(ops) ?? ops.map((op) => rewriteChildren(op, child)));
    // The calls of the guards may be gone by now: `inlineReceiverPredicates` runs before this.
    if (sharing.size > 0)
      for (const [index, fn] of mod.functions.entries()) mod.functions[index] = withBody(fn, rewrite(fn.body));
    for (const { index, original, guard } of recoveries.values()) {
      const hit = shared.get(guard.entry);
      if (hit !== undefined) {
        const recovered = recoveryWrapper(slots, original, guard, box, hit, (invoke) =>
          pairTransfers?.forward(index, invoke, [1, ...guard.inputs]),
        );
        pairTransfers?.forward(index, recovered.body.at(-1));
        mod.functions[index] = recovered;
      }
    }
  };
}
