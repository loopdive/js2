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
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

export interface ReceiverArgumentLayout {
  readonly receiverType: number;
  readonly field: number;
  readonly misses: number;
  readonly receiver: number;
  readonly propMap: number;
}
type Signature = (index: number) => FuncTypeDef | undefined;
type Target = (o: NeutralInstr | undefined) => number | undefined;
type Block = Extract<NeutralInstr, { op: "block" }>;
const local = (o: NeutralInstr | undefined, i: number) => o?.op === "local.get" && o.index === i;
const layoutType = (type: ValType | undefined, d: ReceiverArgumentLayout) =>
  type?.kind === "ref_null" && type.typeIdx === d.propMap;

// Match exactly the prologue installed by receiver-layout. The immutable
// reference points at live cells. Retiring a binding clears the same vector.
function receiverView(fn: WasmFunction<NeutralInstr>, sig: FuncTypeDef, d: ReceiverArgumentLayout, target: Target) {
  const [arg, receiver, owner, base, test, branch, save] = fn.body;
  const n = sig.params.length;
  if (
    arg?.op !== "local.get" ||
    sig.params[arg.index]?.kind !== "anyref" ||
    target(receiver) !== d.receiver ||
    owner?.op !== "local.set" ||
    fn.locals[owner.index - n]?.type.kind !== "anyref" ||
    !local(base, owner.index) ||
    test?.op !== "object.is" ||
    test.type !== d.receiverType ||
    branch?.op !== "if" ||
    branch.blockType.kind !== "val" ||
    !layoutType(branch.blockType.type, d) ||
    save?.op !== "local.set" ||
    !layoutType(fn.locals[save.index - n]?.type, d)
  )
    return;
  const [a, c, f] = branch.then,
    miss = branch.else?.[0];
  if (
    branch.then.length !== 3 ||
    !local(a, owner.index) ||
    c?.op !== "object.as" ||
    c.nullable ||
    c.type !== d.receiverType ||
    f?.op !== "record.get" ||
    f.type !== d.receiverType ||
    f.field !== d.field ||
    branch.else?.length !== 1 ||
    miss?.op !== "global.get" ||
    miss.index !== d.misses
  )
    return;
  const rest = fn.body.slice(7);
  let unsafe = false,
    used = false;
  walkInstructionDag(rest, (op) => {
    if (op.op === "return_call") unsafe = true;
    if (!isLocalAccess(op)) return;
    if (op.op !== "local.get" && (op.index === owner.index || op.index === save.index || op.index === arg.index))
      unsafe = true;
    used ||= op.index === save.index;
  });
  if (unsafe || !used) return;
  return { fn, sig, owner: owner.index, argument: arg.index, layout: save.index, rest };
}
type View = NonNullable<ReturnType<typeof receiverView>>;

// Require the private method-tag test and both original miss branches.
// The original dispatcher and the closure argument remain untouched.
export function guardedBridge(block: Block, types: ReturnType<typeof indexPhysicalTypes>["entries"]) {
  const [arg, test, eqz, miss, again, cast, read, tag, ne, wrong] = block.body;
  if (
    block.blockType.kind !== "empty" ||
    !local(arg, 1) ||
    test?.op !== "object.is" ||
    eqz?.op !== "i32.eqz" ||
    miss?.op !== "br_if" ||
    miss.depth !== 0 ||
    !local(again, 1) ||
    cast?.op !== "object.as" ||
    cast.nullable ||
    cast.type !== test.type ||
    read?.op !== "record.get" ||
    read.type !== test.type ||
    tag?.op !== "i32.const" ||
    ne?.op !== "i32.ne" ||
    wrong?.op !== "br_if" ||
    wrong.depth !== 0
  )
    return false;
  const def = types[test.type]?.definition;
  const carrier = def?.kind === "sub" ? def.type : def;
  const field = carrier?.kind === "struct" ? carrier.fields[read.field] : undefined;
  return field?.mutable === false && field.type.kind === "i32";
}

// Walk backward over single-result expressions only. An unsupported producer
// loses the edge. Nothing is evaluated here or moved across a call or branch.
function operand(
  ops: NeutralInstr[],
  at: number,
  remaining: number,
  signature: Signature,
  target: (o: NeutralInstr) => number | undefined,
) {
  for (let i = at - 1; i >= 0 && i >= at - 96; i--) {
    const op = ops[i]!;
    if (remaining === 1) return op.op === "local.get" ? op.index : undefined;
    switch (op.op) {
      case "local.get":
      case "global.get":
      case "i32.const":
      case "f64.const":
      case "i64.const":
      case "object.null":
        remaining--;
        break;
      case "record.get":
      case "local.tee":
      case "object.as":
      case "object.is":
      case "object.is_null":
      case "object.non_null":
      case "i32.eqz":
      case "f64.convert_i32_s":
        break;
      case "sequence.get":
      case "i32.and":
      case "i32.ne":
      case "i32.eq":
      case "i32.add":
        remaining++;
        break;
      case "if":
        if (op.blockType.kind !== "val") return;
        break;
      case "block":
        if (op.blockType.kind !== "val") return;
        remaining--;
        break;
      case "call": {
        const id = target(op);
        const sig = id === undefined ? undefined : signature(id);
        if (sig?.results.length !== 1) return;
        remaining += sig.params.length - 1;
        break;
      }
      default:
        return;
    }
  }
}

// A physical instruction list can have several parents. Rewrite each list
// once per function, including exception handlers, without recursive descent.
function rewriteBody(
  body: NeutralInstr[],
  replace: (op: NeutralInstr, siblings: NeutralInstr[], index: number, out: NeutralInstr[]) => boolean,
): NeutralInstr[] {
  const result: NeutralInstr[] = [];
  const memo = new WeakMap<NeutralInstr[], NeutralInstr[]>([[body, result]]);
  const stack = [{ input: body, output: result, next: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1]!;
    if (frame.next === frame.input.length) {
      stack.pop();
      continue;
    }
    const at = frame.next++;
    const op = frame.input[at]!;
    if (replace(op, frame.input, at, frame.output)) continue;
    const depth = stack.length;
    frame.output.push(
      rewriteChildren(op, (input) => {
        const known = memo.get(input);
        if (known) return known;
        const output: NeutralInstr[] = [];
        memo.set(input, output);
        // Process sibling arms in source order for stable function numbering.
        stack.splice(depth, 0, { input, output, next: 0 });
        return output;
      }),
    );
  }
  return result;
}

function remap(ops: NeutralInstr[], map: (i: number) => number): NeutralInstr[] {
  return rewriteBody(ops, (op, _ops, _at, out) => {
    if (!isLocalAccess(op)) return false;
    out.push({ ...op, index: map(op.index) });
    return true;
  });
}

function findBridges(
  functions: WasmFunction<NeutralInstr>[],
  types: ReturnType<typeof indexPhysicalTypes>["entries"],
  views: ReadonlyMap<number, View>,
  signature: Signature,
  target: Target,
) {
  const bridges = new Map<number, { entry: number; call: number; block: Block; sig: FuncTypeDef }>();
  // The receiver used by the direct target must be parameter zero of the
  // wrapper. Keep its original guard, closure, hidden arguments and miss.
  for (const [i, fn] of functions.entries()) {
    const block = fn.body[0],
      sig = signature(i);
    if (
      !fn.name.startsWith("__guarded_method_") ||
      fn.exported ||
      fn.locals.length ||
      block?.op !== "block" ||
      sig?.params[0]?.kind !== "anyref" ||
      !guardedBridge(block, types)
    )
      continue;
    let changed = false;
    walkInstructionDag(fn.body, (op) => {
      if (isLocalAccess(op) && op.index === 0 && op.op !== "local.get") changed = true;
    });
    if (changed) continue;
    for (const [call, op] of block.body.entries()) {
      if (call < 10) continue;
      const entry = target(op);
      if (entry === undefined) continue;
      const view = views.get(entry);
      if (!view || operand(block.body, call, view.sig.params.length - view.argument, signature, target) !== 0) continue;
      bridges.set(i, { entry, call, block, sig });
      break;
    }
  }

  return bridges;
}

// Each adapted method retains its public ABI. Guarded callers forward only
// the vector belonging to the very same receiver, never a cached field value.
export function passReceiverArguments(mod: PhysicalModuleStorage<NeutralInstr>, d: ReceiverArgumentLayout) {
  const functions = mod.functions;
  const normalizer = functions[d.receiver]?.body;
  if (mod.imports.length || normalizer?.length !== 1 || !local(normalizer[0], 0)) return;
  const types = indexPhysicalTypes(mod.types).entries;
  const receiver = types[d.receiverType]?.definition;
  const slot = receiver?.kind === "struct" ? receiver.fields[d.field] : undefined;
  const misses = mod.globals[d.misses];
  if (
    slot?.mutable !== false ||
    !layoutType(slot.type, d) ||
    misses?.mutable !== false ||
    misses.type.kind !== "ref" ||
    misses.type.typeIdx !== d.propMap
  )
    return;
  const target: Target = (o) => (o?.op === "call" ? physicalFunctionIndex(mod, o.funcIdx) : undefined);
  const signature: Signature = (i) => {
    const fn = functions[i];
    const t = fn && types[fn.typeIdx]?.definition;
    return t?.kind === "func" ? t : undefined;
  };
  const norm = signature(d.receiver);
  if (
    norm?.params.length !== 1 ||
    norm.params[0]?.kind !== "anyref" ||
    norm.results.length !== 1 ||
    norm.results[0]?.kind !== "anyref"
  )
    return;
  const views = new Map<number, View>();
  for (const [i, fn] of functions.entries()) {
    const sig = signature(i);
    if (!sig) continue;
    const v = receiverView(fn, sig, d, target);
    if (v) views.set(i, v);
  }
  const bridges = findBridges(functions, types, views, signature, target);
  if (!bridges.size) return;
  let next = types.length;
  const entries = new Map<number, number>(),
    wrappers = new Map<number, number>();
  const projected = new Map<number, NeutralInstr[]>();
  const extensions = new Map<FuncTypeDef, number>();
  const extend = (sig: FuncTypeDef) => {
    const prev = extensions.get(sig);
    if (prev !== undefined) return prev;
    extensions.set(sig, next);
    mod.types.push({ kind: "func", params: [...sig.params, slot.type], results: sig.results });
    return next++;
  };
  for (const [caller, v] of views) {
    let changed = false;
    const body = rewriteBody(v.rest, (op, ops, k, out) => {
      const id = target(op),
        bridge = id === undefined ? undefined : bridges.get(id);
      if (id === undefined || !bridge || operand(ops, k, bridge.sig.params.length, signature, target) !== v.owner) {
        return false;
      }
      let wrapper = wrappers.get(id);
      if (wrapper === undefined) {
        let entry = entries.get(bridge.entry);
        if (entry === undefined) {
          entry = functions.push(views.get(bridge.entry)!.fn) - 1;
          entries.set(bridge.entry, entry);
        }
        const fn = functions[id]!,
          body = [...bridge.block.body];
        body.splice(bridge.call, 1, get(bridge.sig.params.length), { op: "call", funcIdx: entry });
        wrapper =
          functions.push({
            ...fn,
            name: fn.name + "__views",
            typeIdx: extend(bridge.sig),
            body: [{ ...bridge.block, body }, ...fn.body.slice(1)],
          }) - 1;
        wrappers.set(id, wrapper);
      }
      out.push(get(v.layout), { op: "call", funcIdx: wrapper });
      changed = true;
      return true;
    });
    if (changed) projected.set(caller, body);
  }
  for (const [i, body] of projected) {
    if (entries.has(i)) continue;
    const v = views.get(i)!;
    functions[i] = { ...v.fn, body: [...v.fn.body.slice(0, 7), ...body] };
  }
  for (const [i, entry] of entries) {
    const v = views.get(i)!,
      n = v.sig.params.length;
    const extra = [v.owner, v.layout];
    functions[entry] = {
      ...v.fn,
      name: v.fn.name + "__views",
      exported: false,
      typeIdx: extend(v.sig),
      body: remap(projected.get(i) ?? v.rest, (l) =>
        l < n ? l : l === v.owner ? v.argument : l === v.layout ? n : l + 1,
      ),
    };
    functions[i] = {
      ...v.fn,
      locals: extra.map((l) => v.fn.locals[l - n]!),
      body: [
        ...remap(v.fn.body.slice(0, 7), (l) => (l < n ? l : n + extra.indexOf(l))),
        ...v.sig.params.map((_, j) => get(j)),
        get(n + 1),
        { op: "call", funcIdx: entry },
      ],
    };
  }
  // Fold small bit-producing methods into the existing checked hit. The
  // public entry still serves arbitrary receivers and first-class calls.
  const inlined = new Map<number, number>();
  for (const [id, wrapper] of wrappers) {
    const bridge = bridges.get(id)!;
    const entry = entries.get(bridge.entry)!;
    const view = views.get(bridge.entry)!;
    const replacement = inlinePredicate(functions[wrapper]!, bridge.sig, functions[entry]!, view.sig, entry, target);
    if (!replacement) continue;
    functions[wrapper] = replacement;
    inlined.set(wrapper, entry);
  }
  return { entries, inlined };
}

// Inline only a tail hit returning an unboxed bit. Preserve the receiver
// check, closure cast and dynamic miss. Additional wrapper locals are fresh
// on every invocation, so no loop reset or rewriting of returns is needed.
function inlinePredicate(
  wrapper: WasmFunction<NeutralInstr>,
  caller: FuncTypeDef,
  method: WasmFunction<NeutralInstr>,
  callee: FuncTypeDef,
  entry: number,
  target: Target,
): WasmFunction<NeutralInstr> | undefined {
  const block = wrapper.body[0];
  if (
    block?.op !== "block" ||
    caller.results.length !== 1 ||
    caller.results[0]?.kind !== "i32" ||
    callee.results.length !== 1 ||
    callee.results[0]?.kind !== "i32" ||
    block.body.at(-1)?.op !== "return" ||
    target(block.body.at(-2)) !== entry ||
    method.locals.length > 16 ||
    (method.body.at(-1)?.op !== "unreachable" && method.body.at(-1)?.op !== "return")
  )
    return;
  // The self argument must be unused. Evaluate its original checked cast
  // regardless. Every other argument (including the layout) must be a
  // simple, read-only local. No operand, call or mutation is reordered.
  const n = callee.params.length + 1,
    m = caller.params.length + 1;
  const args = block.body.slice(12, -2);
  const cast = block.body[11];
  if (!local(block.body[10], 1) || cast?.op !== "object.as" || cast.nullable || args.length !== n - 1) return;
  const map = [-1];
  for (const arg of args) {
    if (arg.op !== "local.get" || arg.index >= m) return;
    map.push(arg.index);
  }
  // A shared arm is encoded at every use. Bound the number of emitted
  // instructions, even for an exponentially shared graph.
  const pending = [method.body];
  let budget = 80;
  while (pending.length) {
    for (const op of pending.pop()!) {
      if (
        --budget < 0 ||
        "depth" in op ||
        op.op === "br_table" ||
        op.op === "try_table" ||
        op.op === "return_call" ||
        op.op === "loop"
      )
        return;
      if (isLocalAccess(op) && (op.index === 0 || (op.index < n && op.op !== "local.get"))) return;
      walkChildren(op, (child) => pending.push(child));
    }
  }
  const hit = remap(method.body, (l) => (l < n ? map[l]! : m + l - n));
  const body: NeutralInstr[] = [...block.body.slice(0, 12), { op: "drop" }, ...hit];
  return { ...wrapper, locals: method.locals, body: [{ ...block, body }, ...wrapper.body.slice(1)] };
}
