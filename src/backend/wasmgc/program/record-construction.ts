// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { BUILTIN_IDENTITY_ONLY_FLAG } from "../../../runtime/wasmgc/values/builtin-function-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { BUILTIN_REALM_INITIALIZED, NOT_CONSTRUCTOR } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
  recordGet,
  objectIs,
  objectAs,
  globalGet,
  globalSet,
  nullableRef,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { SHARED_RECORD_INITIALIZER } from "../../../shared/contracts/ordinary-record-layout.js";
import { forcesMiss } from "../../../shared/contracts/forced-misses.js";
import {
  isTailCall,
  isLocalAccess,
  rewriteChildren,
  walkChildren,
  walkInstructionDag,
} from "../../../wasm/model/instruction-walk.js";
import { oneBlockDeeper } from "../../../wasm/model/branch-targets.js";
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { allocateRecord, type RecordLayout } from "./compact-record-storage.js";
import { installConstructorCell } from "./source-closure-call-proof.js";
import { checkedMap, liveField } from "./literal-field-tests.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { guardedBridge, remapReceiverLocals } from "./receiver-arguments.js";
import { MIN_PROTOTYPE_SIZE, type NativeReceiverSlots } from "./receiver-layout-bodies.js";
import type { ParentAbsence } from "./compact-record-parents.js";
import { freshConstructorPrefix } from "./record-construction-prefix.js";
import { predicateUndefinedSource } from "./predicate-entries.js";
import { trailingFieldGuard } from "./chained-field-tests.js";

type Sites = {
  callers: ReadonlySet<number>;
  eligible: ReadonlyMap<number, readonly number[] | undefined>;
  factory: number;
};
type Block = Extract<NeutralInstr, { op: "block" }>;
const local = (op: NeutralInstr | undefined, i: number) => op?.op === "local.get" && op.index === i;
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const nil: NeutralInstr = { op: "object.null", type: COMPARABLE_OBJECT };
const anyref = { kind: "anyref" } as const;

// A direct call may throw. Only dispense with the replacement-object test when
// all its normal exits are the realm's undefined and there can be no fallthrough.
function undefinedResult(mod: PhysicalModuleStorage<NeutralInstr>, fn: WasmFunction<NeutralInstr>, global: number) {
  if (fn.body.at(-1)?.op !== "return" || mod.globals[global]?.mutable !== false) return false;
  // Breadth first sees a shared arm at its shallowest nesting. Any branch that
  // can escape the function at any use is visible at that depth.
  const seen = new WeakSet<NeutralInstr[]>();
  const pending = [{ ops: fn.body, depth: 0 }];
  for (const { ops, depth } of pending) {
    if (seen.has(ops)) continue;
    seen.add(ops);
    for (const [i, op] of ops.entries()) {
      if (op.op === "return") {
        const input = ops[i - 1];
        const from = input?.op === "call" ? mod.functions[physicalFunctionIndex(mod, input.funcIdx)]?.body : undefined;
        const result = from?.length === 1 ? from[0] : input;
        if (result?.op !== "global.get" || result.index !== global) return false;
      }
      if (
        isTailCall(op) ||
        op.op === "br_table" ||
        op.op === "try_table" ||
        ((op.op === "br" || op.op === "br_if" || op.op === "br_on_non_null") && op.depth >= depth)
      )
        return false;
      walkChildren(op, (child) => pending.push({ ops: child, depth: depth + 1 }));
    }
  }
  return true;
}

// The receiver doubles as the result slot on success. A bridge spilling
// into a parameter, branching or converting an operand cannot use this ABI.
function straightBridge(block: Block, undefinedGlobal: number) {
  return (
    local(block.body[10], 1) &&
    block.body
      .slice(12, -2)
      .every(
        (op) =>
          op.op === "local.get" ||
          op.op === "i32.const" ||
          op.op === "object.null" ||
          (op.op === "global.get" && op.index === undefinedGlobal),
      )
  );
}

type Fresh = NonNullable<ReturnType<typeof freshConstructorPrefix>>;
type FoldedGuard = NonNullable<ReturnType<typeof initializedGuard>>;
type Initialized = {
  readonly plan: Fresh;
  readonly suffix?: number;
  readonly cache: ParentAbsence;
  readonly guard?: FoldedGuard;
};

function initializedGuard(mod: PhysicalModuleStorage<NeutralInstr>, d: RecordLayout, plan: Fresh, sig: FuncTypeDef) {
  const guard = trailingFieldGuard(plan.suffix[0]);
  const closure = sig.params[0];
  if (
    !guard ||
    closure?.kind !== "ref_null" ||
    !predicateUndefinedSource(mod, d.records!.undefinedGlobal)(guard.answer)
  )
    return;
  const view = plan.live.find((value) => guard.layout === value.index);
  if (view?.kind !== "view") return;
  const inScratch = (index: number) => index >= guard.base && index < guard.base + guard.scratch.length;
  let valid = true;
  walkInstructionDag(guard.checks, (op) => {
    if (isLocalAccess(op) && !inScratch(op.index) && !(op.op === "local.get" && op.index === guard.layout))
      valid = false;
  });
  // A missed check must leave no local changes visible in the shared suffix.
  const slow = plan.suffix.slice(1);
  walkInstructionDag(slow, (op) => {
    if (isLocalAccess(op) && inScratch(op.index)) valid = false;
  });
  if (valid) return { ...guard, view, closure };
}

function initializedEntry(
  mod: PhysicalModuleStorage<NeutralInstr>,
  d: RecordLayout,
  types: PhysicalModuleStorage<NeutralInstr>["types"],
  functions: WasmFunction<NeutralInstr>[],
  suffixes: Map<number, { original: WasmFunction<NeutralInstr>; suffix: number; guarded: boolean }>,
  entry: number,
  bridge: NeutralInstr[],
  cache: ParentAbsence,
  table: ReturnType<typeof indexPhysicalTypes>["entries"],
  boxNumber: number | undefined,
  requireShared: boolean,
): Initialized | undefined {
  const prior = suffixes.get(entry);
  const fn = prior?.original ?? functions[entry]!;
  const sig = table[fn.typeIdx]?.definition;
  if (sig?.kind !== "func") return;
  const plan = freshConstructorPrefix(mod, d, fn, sig, bridge, table, boxNumber);
  if (!plan || (requireShared && plan.mode !== SHARED_RECORD_INITIALIZER)) return;
  if (
    plan.mode === SHARED_RECORD_INITIALIZER &&
    plan.suffix.length === 2 &&
    plan.suffix[1]?.op === "return" &&
    predicateUndefinedSource(mod, d.records!.undefinedGlobal)(plan.suffix[0])
  )
    return { plan, cache };
  const guard = initializedGuard(mod, d, plan, sig);
  if (prior) return prior.guarded === !!guard ? { plan, suffix: prior.suffix, cache, guard } : undefined;
  const n = sig.params.length;
  const params = new Map(plan.live.map(({ index }, i) => [index, n + i]));
  const typeIndex = indexPhysicalTypes(types).entries.length;
  const split: FuncTypeDef = {
    kind: "func",
    params: [...sig.params, ...plan.live.map(({ index }) => fn.locals[index - n]!.type)],
    results: sig.results,
  };
  types.push(split);
  const suffix = functions.length;
  functions.push({
    ...fn,
    name: fn.name + "__initialized_record",
    typeIdx: typeIndex,
    exported: false,
    body: remapReceiverLocals(guard ? plan.suffix.slice(1) : plan.suffix, (index) =>
      index < n ? index : (params.get(index) ?? index + params.size),
    ),
  });
  functions[entry] = {
    ...fn,
    body: [
      ...fn.body.slice(0, plan.start),
      ...(guard ? [guard.block] : []),
      ...sig.params.map((_, i) => get(i)),
      ...plan.live.map(({ index }) => get(index)),
      { op: "call", funcIdx: suffix },
    ],
  };
  suffixes.set(entry, { original: fn, suffix, guarded: !!guard });
  return { plan, suffix, cache, guard };
}

type ConstructorCell = ReturnType<typeof installConstructorCell>;

function readConstructorPrototype(
  s: RecordLayout,
  bag: number,
  map: number,
  cell: number,
  key: number,
  slot: ConstructorCell,
): NeutralInstr[] {
  if (!slot)
    return [
      ...checkedMap(s, bag, map),
      get(bag),
      objectAs(s.object),
      recordGet(s.object, OBJECT_FIELD.flags),
      n(NOT_CONSTRUCTOR),
      { op: "i32.and" },
      miss,
      globalGet(s.records!.prototypeKey),
      set(key),
      ...liveField(s, { map, cell }, key),
    ];
  const { typeIdx, field } = slot;
  return [
    get(bag),
    objectIs(typeIdx),
    { op: "i32.eqz" },
    miss,
    globalGet(s.state),
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    get(bag),
    objectAs(typeIdx),
    recordGet(s.object, OBJECT_FIELD.flags),
    n(BUILTIN_IDENTITY_ONLY_FLAG | NOT_CONSTRUCTOR),
    { op: "i32.and" },
    miss,
    get(bag),
    objectAs(typeIdx),
    recordGet(typeIdx, field),
    tee(cell),
    { op: "object.is_null" },
    miss,
    ...maskOwnDataEntryFlags(s.propEntry, cell),
    miss,
    get(cell),
    recordGet(s.propEntry, PROP_ENTRY_FIELD.value),
  ];
}

// A hit identifies the checked bag and the current chain, not a value
// of the mutable prototype property. Reload its live data every time.
function checkedConstructor(
  s: RecordLayout,
  slot: NonNullable<ConstructorCell>,
  witness: NonNullable<ReturnType<ParentAbsence["constructorWitness"]>>,
  bag: number,
  proto: number,
  row: number,
): NeutralInstr[] {
  const reject = { op: "i32.eqz" } as const;
  const same = { op: "object.same" } as const;
  return [
    globalGet(s.state),
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    miss,
    get(bag),
    objectIs(COMPARABLE_OBJECT),
    reject,
    miss,
    get(bag),
    objectAs(COMPARABLE_OBJECT),
    globalGet(witness.bag),
    same,
    reject,
    miss,
    globalGet(witness.bag),
    objectAs(slot.typeIdx),
    // The slot has one writer during bag initialization. A published
    // non-configurable own data cell cannot be removed or become an accessor.
    recordGet(slot.typeIdx, slot.field),
    recordGet(s.propEntry, PROP_ENTRY_FIELD.value),
    tee(proto),
    objectIs(COMPARABLE_OBJECT),
    reject,
    miss,
    get(proto),
    objectAs(COMPARABLE_OBJECT),
    globalGet(witness.first),
    same,
    reject,
    miss,
    globalGet(witness.shape),
    tee(row),
    globalGet(witness.proof),
    same,
    reject,
    miss,
  ];
}

// Keep the original bridge's private immutable tag test, actual arguments,
// closure environment and hidden parameters. No JS runs before the last miss.
// The bag slot and the descriptor value are reloaded on every construction.
function buildHelper(
  s: RecordLayout,
  wrapper: WasmFunction<NeutralInstr>,
  block: Block,
  entry: number,
  factory: number,
  count: number,
  self: number,
  initialized?: Initialized,
  slot?: ConstructorCell,
): WasmFunction<NeutralInstr> {
  const bag = count,
    map = count + 1,
    cell = count + 2,
    key = count + 3,
    proto = count + 4,
    row = count + 5;
  const locals: LocalDef[] = [
    { name: "bag", type: anyref },
    { name: "map", type: nullableRef(s.propMap) },
    { name: "cell", type: nullableRef(s.propEntry) },
    { name: "key", type: anyref },
    { name: "proto", type: anyref },
    ...(initialized ? [{ name: "constructorShape", type: nullableRef(s.shape) }] : []),
  ];
  const local = (name: string, type: ValType) => count + locals.push({ name, type }) - 1;
  const finish: NeutralInstr[] = [];
  if (initialized?.suffix !== undefined) {
    const { plan, suffix, guard } = initialized;
    finish.push(set(0));
    if (guard) {
      const closure = local("initializedClosure", guard.closure);
      const view = local("initializedView", nullableRef(s.viewMap ?? s.propMap));
      const scratch = count + locals.length;
      locals.push(...guard.scratch);
      finish.push(
        ...plan.inputs[0]!,
        set(closure),
        ...guard.view.ops,
        set(view),
        {
          ...guard.block,
          body: [
            ...remapReceiverLocals(guard.checks, (i) => (i === guard.layout ? view : scratch + (i - guard.base))),
            get(0),
            { op: "return" },
          ],
        },
        get(closure),
        ...plan.inputs.slice(1).flat(),
        ...plan.live.flatMap((live) => (live === guard.view ? [get(view)] : live.ops)),
      );
    } else finish.push(...plan.inputs.flat(), ...plan.live.flatMap(({ ops }) => ops));
    finish.push({ op: "call", funcIdx: suffix }, { op: "drop" }, get(0));
  }
  const lookup: NeutralInstr[] = [
    ...readConstructorPrototype(s, bag, map, cell, key, slot),
    tee(proto),
    objectIs(s.object),
    { op: "i32.eqz" },
    miss,
  ];
  const fallback: NeutralInstr[] = [
    get(proto),
    { op: "call", funcIdx: factory },
    set(0),
    ...block.body.slice(10, -1),
    { op: "drop" },
    get(0),
    { op: "return" },
  ];
  const body: NeutralInstr[] = [
    ...block.body.slice(0, 10),
    get(1),
    objectAs(self),
    recordGet(self, CLOSURE_BAG_FIELD_IDX),
    set(bag),
  ];
  const group = (body: NeutralInstr[]): Block => ({ op: "block", blockType: { kind: "empty" }, body });
  if (!initialized) body.push(...lookup, ...fallback);
  else {
    const { plan, cache } = initialized;
    const validate: NeutralInstr[] = [
      get(proto),
      objectAs(s.object),
      recordGet(s.object, OBJECT_FIELD.count),
      n(MIN_PROTOTYPE_SIZE),
      { op: "i32.ge_u" },
      miss,
      ...cache.constructorRow(plan.mode, proto, row, plan.keys),
    ];
    const allocate: NeutralInstr[] = [
      ...allocateRecord(s, proto, { shape: row, values: plan.values }),
      ...finish,
      { op: "return" },
    ];
    const witness = slot && cache.constructorWitness(plan.mode, plan.keys);
    if (slot && witness) {
      // The fast and cold paths reach the same allocation and suffix.
      // Failed lookup still returns the miss sentinel; a valid but different
      // prototype still constructs normally, including any inherited setters.
      body.push(
        group([
          group([...checkedConstructor(s, slot, witness, bag, proto, row), { op: "br", depth: 1 }]),
          ...oneBlockDeeper(lookup),
          group([
            ...validate,
            get(cell),
            recordGet(s.propEntry, PROP_ENTRY_FIELD.flags),
            n(flags.configurable),
            { op: "i32.and" },
            miss,
            get(bag),
            objectAs(s.object),
            globalSet(witness.bag),
            { op: "br", depth: 1 },
          ]),
          ...fallback,
        ]),
        ...allocate,
      );
    } else body.push(...lookup, group([...validate, ...allocate]), ...fallback);
  }
  return {
    name: "__try_construct_record_" + entry + "_" + (count - 2),
    typeIdx: wrapper.typeIdx,
    exported: false,
    locals,
    body: [group(body), nil],
  };
}

type Records = NonNullable<NativeReceiverSlots["records"]>;
type Guards = NonNullable<Records["construction"]>;
type Target = (op?: NeutralInstr) => number | undefined;
const reload = (save?: NeutralInstr, read?: NeutralInstr) => save?.op === "local.set" && local(read, save.index);

// Prove the selected arm for the live ordinary prototype or the constructor's
// undefined result. Only the realm's pure predicates may be skipped. Track
// every spill so a skipped store cannot change a later operand.
function knownKindBranch(
  ops: NeutralInstr[],
  start: number,
  value: number,
  kind: "object" | "undefined",
  checks: Guards,
  target: Target,
) {
  const stack: boolean[] = [];
  const bits = new Map<number, boolean>();
  for (let i = start; i < ops.length; i++) {
    const op = ops[i]!;
    if (local(op, value)) {
      const predicate = ops[++i],
        id = target(predicate);
      if (id === checks.isUndefined) stack.push(kind === "undefined");
      else if (id !== undefined && id === checks.isOrdinary) stack.push(kind === "object");
      else if (
        predicate?.op === "object.is_null" ||
        id === checks.isFunction ||
        (id !== undefined && checks.primitive.has(id))
      )
        stack.push(false);
      else return;
    } else if (op.op === "local.set" && op.index !== value && stack.length) bits.set(op.index, stack.pop()!);
    else if (op.op === "local.get" && bits.has(op.index)) stack.push(bits.get(op.index)!);
    else if (op.op === "i32.eqz" && stack.length) stack.push(!stack.pop());
    else if (op.op === "i32.or" && stack.length >= 2) {
      const right = stack.pop()!;
      stack.push(stack.pop()! || right);
    } else if (
      op.op === "if" &&
      op.blockType.kind === "val" &&
      op.blockType.type.kind === "anyref" &&
      op.else &&
      stack.length === 1
    ) {
      return { next: i + 1, selected: stack[0] ? op.then : op.else, spills: bits };
    } else return;
  }
}

// Follow only the branch selected by a non-null ordinary object. A nested
// result may be forwarded through a temporary before its enclosing join.
function allocationPath(b: NeutralInstr[], proto: number, target: Target, checks: Guards, factory: number) {
  const first = knownKindBranch(b, 5, proto, "object", checks, target);
  if (!first) return;
  const stored = new Set([proto, ...first.spills.keys()]);
  let ops = first.selected;
  for (;;) {
    const call = ops[1];
    if (local(ops[0], proto) && call?.op === "call" && call.funcIdx === factory) {
      return ops.length === 2 ? { next: first.next, stored } : undefined;
    }
    const arm = knownKindBranch(ops, 0, proto, "object", checks, target);
    if (!arm) return;
    for (const index of arm.spills.keys()) stored.add(index);
    if (ops.length !== arm.next) {
      const save = ops[arm.next];
      if (ops.length !== arm.next + 2 || save?.op !== "local.set" || !reload(save, ops[arm.next + 1])) return;
      stored.add(save.index);
    }
    ops = arm.selected;
  }
}

function keepsReceiver(ops: NeutralInstr[], receiver: number, answer: number, checks: Guards, target: Target) {
  if (answer === receiver) return false;
  const arm = knownKindBranch(ops, 0, answer, "undefined", checks, target);
  if (!arm) return false;
  // The value of the arm may pass through a temporary of its own.
  const [save, result, ...rest] = ops.slice(arm.next);
  return (
    (save === undefined || (rest.length === 0 && reload(save, result))) &&
    !arm.spills.has(receiver) &&
    arm.selected.length === 1 &&
    local(arm.selected[0], receiver)
  );
}

/** `new fn(…)` at `start`: the arm of a constructor, behind the test for a function where the IR has not decided it. */
function ordinaryConstruction(body: NeutralInstr[], start: number, checks: Guards, target: Target) {
  const [loaded, test, branch] = body.slice(start, start + 3);
  if (loaded?.op !== "local.get" || branch?.op !== "if") return;
  if (branch.blockType.kind !== "val" || branch.blockType.type.kind !== "anyref") return;
  if (target(test) === checks.constructible) return { fn: loaded.index, b: branch.then };
  if (target(test) !== checks.isFunction) return;
  let ops = branch.then;
  if (checks.closureLayout !== undefined && target(ops[1]) === checks.closureLayout) {
    const [arg, , layout, choice, save, result] = ops;
    if (
      ops.length !== 6 ||
      arg?.op !== "local.get" ||
      layout?.op !== "if" ||
      layout.then.length !== 1 ||
      layout.then[0]?.op !== "i32.const" ||
      layout.then[0].value !== 0 ||
      choice?.op !== "if" ||
      !choice.else ||
      !reload(save, result) ||
      !local(choice.else[0], arg.index)
    )
      return;
    ops = choice.else;
  }
  const [fn, check, call, save, result] = ops;
  if (
    local(fn, loaded.index) &&
    target(check) === checks.constructible &&
    call?.op === "if" &&
    ((ops.length === 5 && reload(save, result)) || ops.length === 3)
  )
    return { fn: loaded.index, b: call.then };
}

function invocation(
  tail: NonNullable<ReturnType<typeof ordinaryConstruction>>,
  s: Records,
  getter: number,
  factory: number,
  target: Target,
) {
  const { b, fn } = tail;
  const [owner, key, base, read, proto] = b;
  if (
    !local(owner, fn) ||
    key?.op !== "global.get" ||
    key.index !== s.prototypeKey ||
    !local(base, fn) ||
    target(read) !== getter ||
    proto?.op !== "local.set"
  )
    return;
  const path = allocationPath(b, proto.index, target, s.construction!, factory);
  if (!path) return;
  const fresh = b[path.next];
  if (fresh?.op !== "local.set" || !local(b[path.next + 1], fresh.index) || !local(b[path.next + 2], fn)) return;
  path.stored.add(fresh.index);
  let k = path.next + 2;
  for (; k < b.length; k++) {
    const arg = b[k]!;
    if (arg.op !== "local.get") break;
    if (path.stored.has(arg.index)) return;
  }
  const call = b[k],
    answer = b[k + 1];
  if (call?.op !== "call" || !call.prototypeMethod || answer?.op !== "local.set") return;
  if (!keepsReceiver(b.slice(k + 2), fresh.index, answer.index, s.construction!, target)) return;
  return { args: b.slice(path.next + 2, k), bridge: target(call)! };
}

export function specializeConstructors(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: RecordLayout,
  getter: number,
  types: PhysicalModuleStorage<NeutralInstr>["types"],
  functions: WasmFunction<NeutralInstr>[],
  sites: Sites,
  cache: ParentAbsence | undefined,
  boxNumber: number | undefined,
) {
  const s = slots.records!;
  if (!s.construction || !literalPropertyKey(mod.globals[s.prototypeKey], slots.hashedString)) return;
  const table = indexPhysicalTypes(mod.types).entries;
  const target: Target = (op) =>
    op?.op === "call"
      ? op.funcIdx === sites.factory
        ? sites.factory
        : physicalFunctionIndex(mod, op.funcIdx)
      : undefined;
  let slot: ConstructorCell;
  const handlers = new Map<number, { helper: number; shared: boolean }>();
  const suffixes = new Map<number, { original: WasmFunction<NeutralInstr>; suffix: number; guarded: boolean }>();
  const returns = new Map<number, boolean>();

  function handler(bridge: number, argc: number, requireShared: boolean) {
    const previous = handlers.get(bridge);
    if (previous) return !requireShared || previous.shared ? previous.helper : undefined;
    const wrapper = mod.functions[bridge],
      block = wrapper?.body[0];
    if (
      !wrapper?.name.startsWith("__guarded_method_") ||
      wrapper.locals.length ||
      wrapper.exported ||
      block?.op !== "block" ||
      !guardedBridge(block, table) ||
      !straightBridge(block, s.undefinedGlobal)
    )
      return;
    const tag = block.body[7],
      self = block.body[11],
      entry = target(block.body.at(-2));
    if (
      entry === undefined ||
      tag?.op !== "i32.const" ||
      tag.value !== entry ||
      self?.op !== "object.as" ||
      self.nullable ||
      block.body.at(-1)?.op !== "return" ||
      !sites.eligible.get(entry)
    )
      return;
    if (!returns.has(entry)) returns.set(entry, undefinedResult(mod, mod.functions[entry]!, s.undefinedGlobal));
    if (!returns.get(entry)) return;
    const type = table[wrapper.typeIdx]?.definition;
    if (
      type?.kind !== "func" ||
      type.params.length !== argc + 1 ||
      type.params.some((t) => t.kind !== "anyref") ||
      type.results.length !== 1 ||
      type.results[0]?.kind !== "anyref"
    )
      return;
    const initialized =
      cache &&
      initializedEntry(
        mod,
        slots,
        types,
        functions,
        suffixes,
        entry,
        block.body,
        cache,
        table,
        boxNumber,
        requireShared,
      );
    const shared = initialized?.plan.mode === SHARED_RECORD_INITIALIZER;
    if (requireShared && !shared) return;
    if (initialized && slots.retireBeforeFlags) slot ??= installConstructorCell(slots, types, functions);
    const helper = functions.length;
    functions.push(
      buildHelper(
        slots,
        wrapper,
        block,
        entry,
        sites.factory,
        type.params.length,
        self.type,
        initialized,
        initialized && slot,
      ),
    );
    handlers.set(bridge, { helper, shared });
    return helper;
  }

  for (const index of sites.callers) {
    const f = functions[index]!,
      sig = table[f.typeIdx]?.definition;
    if (sig?.kind !== "func" || sig.results.length !== 1 || sig.results[0]?.kind !== "anyref") continue;
    const tmp = sig.params.length + f.locals.length;
    let changed = false;
    const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>();
    function rewrite(ops: NeutralInstr[]): NeutralInstr[] {
      const cached = memo.get(ops);
      if (cached) return cached;
      const body: NeutralInstr[] = [];
      memo.set(ops, body);
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        const tail = ordinaryConstruction(ops, i, s.construction!, target);
        if (!tail) {
          body.push(rewriteChildren(op, rewrite));
          continue;
        }
        const end = i + 3;
        const terminal = ops === f.body && end === ops.length - 1 && ops[end]?.op === "return";
        const edge = invocation(tail, s, getter, sites.factory, target);
        const fallback = ops.slice(i, end);
        if (
          edge &&
          (terminal || edge.args.length === 1) &&
          canMoveConstruction(f.body, ops, i, end, fallback, terminal) &&
          !forcesMiss()
        ) {
          const helper = handler(edge.bridge, edge.args.length, !terminal);
          if (helper !== undefined) {
            body.push(
              nil,
              ...edge.args,
              { op: "call", funcIdx: helper },
              tee(tmp),
              { op: "object.is_null" },
              { op: "if", blockType: { kind: "val", type: anyref }, then: fallback, else: [get(tmp)] },
            );
            changed = true;
            i = end - 1;
            continue;
          }
        }
        body.push(rewriteChildren(op, rewrite));
      }
      return body;
    }
    const body = rewrite(f.body);
    if (changed) functions[index] = { ...f, body, locals: [...f.locals, { name: "constructed", type: anyref }] };
  }
}

/** A nested value may discard only its private expansion locals. A use in a
 * sibling, parent, or shared child keeps the original allocation sequence. */
function canMoveConstruction(
  body: NeutralInstr[],
  region: NeutralInstr[],
  start: number,
  end: number,
  fallback: NeutralInstr[],
  terminal: boolean,
) {
  let relative = false;
  const stores = new Set<number>();
  walkInstructionDag(fallback, (op) => {
    if (
      op.op === "br" ||
      op.op === "br_if" ||
      op.op === "br_table" ||
      op.op === "br_on_non_null" ||
      op.op === "try_table" ||
      op.op === "rethrow"
    )
      relative = true;
    if (op.op === "local.set" || op.op === "local.tee") stores.add(op.index);
  });
  if (relative || terminal) return !relative;
  // A later execution of this expression may miss after an earlier hit
  // skipped the stores. The cold path must initialize its own spills on
  // every incoming path, including sibling arms of a shared buffer.
  let budget = 1024;
  function initializesSpills(ops: NeutralInstr[], defined: Set<number>): boolean {
    for (const op of ops) {
      if (--budget < 0) return false;
      if (op.op === "local.get" && stores.has(op.index) && !defined.has(op.index)) return false;
      if (op.op === "local.set" || op.op === "local.tee") defined.add(op.index);
      if (op.op === "if") {
        const left = new Set(defined);
        const right = new Set(defined);
        if (!initializesSpills(op.then, left) || (op.else && !initializesSpills(op.else, right))) return false;
        for (const local of left) if (right.has(local)) defined.add(local);
      } else if (op.op === "block") {
        if (!initializesSpills(op.body, defined)) return false;
      } else {
        let nested = false;
        walkChildren(op, () => {
          nested = true;
        });
        if (nested) return false;
      }
    }
    return true;
  }
  if (!initializesSpills(fallback, new Set())) return false;
  const seen = new Set<NeutralInstr[]>([body]);
  for (const ops of seen)
    for (const [i, op] of ops.entries()) {
      if (ops === region && i >= start && i < end) continue;
      if (op.op === "local.get" && stores.has(op.index)) return false;
      walkChildren(op, (child) => seen.add(child));
    }
  return true;
}
