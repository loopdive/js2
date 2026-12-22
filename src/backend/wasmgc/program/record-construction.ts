// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NOT_CONSTRUCTOR } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  localTee as tee,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";

import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { field, nullable } from "./compact-record-storage.js";
import { checkedMap, liveField } from "./literal-field-tests.js";
import { literalPropertyKey } from "./literal-property-key.js";
import { guardedBridge } from "./receiver-arguments.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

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
        op.op === "return_call" ||
        op.op === "br_table" ||
        op.op === "try_table" ||
        ((op.op === "br" || op.op === "br_if") && op.depth >= depth)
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

// Keep the original bridge's private immutable tag test, actual arguments,
// closure environment and hidden parameters. No JS runs before the last miss.
// The bag slot and the descriptor value are reloaded on every construction.
function buildHelper(
  s: NativeReceiverSlots,
  wrapper: WasmFunction<NeutralInstr>,
  block: Block,
  entry: number,
  factory: number,
  count: number,
  self: number,
): WasmFunction<NeutralInstr> {
  const bag = count,
    map = count + 1,
    cell = count + 2,
    key = count + 3,
    proto = count + 4;
  return {
    name: "__try_construct_record_" + entry + "_" + (count - 2),
    typeIdx: wrapper.typeIdx,
    exported: false,
    locals: [
      { name: "bag", type: anyref },
      { name: "map", type: nullable(s.propMap) },
      { name: "cell", type: nullable(s.propEntry) },
      { name: "key", type: anyref },
      { name: "proto", type: anyref },
    ],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...block.body.slice(0, 10),
          get(1),
          { op: "object.as", type: self },
          field(self, CLOSURE_BAG_FIELD_IDX),
          set(bag),
          ...checkedMap(s, bag, map),
          get(bag),
          { op: "object.as", type: s.object },
          field(s.object, OBJECT_FIELD.flags),
          n(NOT_CONSTRUCTOR),
          { op: "i32.and" },
          miss,
          { op: "global.get", index: s.records!.prototypeKey },
          set(key),
          ...liveField(s, { map, cell }, key),
          tee(proto),
          { op: "object.is", type: s.object },
          { op: "i32.eqz" },
          miss,
          get(proto),
          { op: "call", funcIdx: factory },
          set(0),
          ...block.body.slice(10, -1),
          { op: "drop" },
          get(0),
          { op: "return" },
        ],
      },
      nil,
    ],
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
      const save = ops[2];
      if (ops.length !== 4 || save?.op !== "local.set" || !reload(save, ops[3])) return;
      stored.add(save.index);
      return { next: first.next, stored };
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
  return (
    arm?.next === ops.length &&
    !arm.spills.has(receiver) &&
    arm.selected.length === 1 &&
    local(arm.selected[0], receiver)
  );
}

// Only a terminal factory can discard all the expansion's private locals.
// There is no post-join use, exception handler or label outside this expression.
function ordinaryTail(body: NeutralInstr[], checks: Guards, target: Target) {
  const end = body.length;
  const branch = body[end - 2],
    loaded = body[end - 4],
    test = body[end - 3];
  if (
    body[end - 1]?.op !== "return" ||
    branch?.op !== "if" ||
    branch.blockType.kind !== "val" ||
    branch.blockType.type.kind !== "anyref"
  )
    return;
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
    fn?.op !== "local.get" ||
    target(check) !== checks.constructible ||
    call?.op !== "if" ||
    !((ops.length === 5 && reload(save, result)) || ops.length === 3)
  )
    return;
  if (test?.op === "i32.const" && test.value === 1) return { start: end - 3, fn: fn.index, b: call.then };
  if (local(loaded, fn.index) && target(test) === checks.isFunction)
    return { start: end - 4, fn: fn.index, b: call.then };
}

function invocation(
  tail: NonNullable<ReturnType<typeof ordinaryTail>>,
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
  slots: NativeReceiverSlots,
  getter: number,
  functions: WasmFunction<NeutralInstr>[],
  sites: Sites,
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
  const handlers = new Map<number, number>();
  const returns = new Map<number, boolean>();
  for (const index of sites.callers) {
    const f = functions[index]!,
      sig = table[f.typeIdx]?.definition;
    if (sig?.kind !== "func" || sig.results.length !== 1 || sig.results[0]?.kind !== "anyref") continue;
    const tail = ordinaryTail(f.body, s.construction, target);
    if (!tail) continue;
    const edge = invocation(tail, s, getter, sites.factory, target);
    if (!edge) continue;
    // A single value join keeps all slow allocation arms out of the hit path.
    // Nest only a tail with no relative transfers, including handler targets.
    const fallback = f.body.slice(tail.start, -1);
    let relative = false;
    walkInstructionDag(fallback, ({ op }) => {
      if (op === "br" || op === "br_if" || op === "br_table" || op === "try_table" || op === "rethrow") relative = true;
    });
    if (relative) continue;
    const { bridge, args } = edge;
    let helper = handlers.get(bridge);
    if (helper === undefined) {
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
        continue;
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
        continue;
      if (!returns.has(entry)) returns.set(entry, undefinedResult(mod, mod.functions[entry]!, s.undefinedGlobal));
      if (!returns.get(entry)) continue;
      const type = table[wrapper.typeIdx]?.definition;
      if (
        type?.kind !== "func" ||
        type.params.length !== args.length + 1 ||
        type.params.some((t) => t.kind !== "anyref") ||
        type.results.length !== 1 ||
        type.results[0]?.kind !== "anyref"
      )
        continue;
      helper = functions.length;
      functions.push(buildHelper(slots, wrapper, block, entry, sites.factory, type.params.length, self.type));
      handlers.set(bridge, helper);
    }
    // Slot zero is the bridge's receiver parameter, filled only after allocation.
    const tmp = sig.params.length + f.locals.length;
    const construct: NeutralInstr[] = [
      nil,
      ...args,
      { op: "call", funcIdx: helper },
      tee(tmp),
      { op: "object.is_null" },
      { op: "if", blockType: { kind: "val", type: anyref }, then: fallback, else: [get(tmp)] },
      { op: "return" },
    ];
    functions[index] = {
      ...f,
      body: [...f.body.slice(0, tail.start), ...construct],
      locals: [...f.locals, { name: "constructed", type: anyref }],
    };
  }
}
