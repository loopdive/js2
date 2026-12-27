// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  CLOSURE_BAG_FIELD_IDX as BAG,
  CLOSURE_CAPTURE_FIELD_BASE as HEADER,
} from "../../../runtime/wasmgc/values/closure-layouts.js";
import {
  localGet as get,
  localSet as set,
  i32Const as n,
  objectAs,
  objectIs,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { walkChildren } from "../../../wasm/model/instruction-walk.js";
import { callersOf, holdersOf, holding } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { privateMethodTag } from "./guarded-prototype-methods.js";
import { canonicalTypes, subtypesOf } from "./canonical-gc-types.js";
import { literalPropertyKey } from "./literal-property-key.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const touchesRecords = holding("record.new", "record.set");

type Tag = NonNullable<ReturnType<typeof privateMethodTag>>;
type Cursor = NonNullable<NativeReceiverSlots["cursor"]>;
const empty = { kind: "empty" } as const;
const miss: NeutralInstr = { op: "br_if", depth: 0 };
const eqz: NeutralInstr = { op: "i32.eqz" };
const local = (o: NeutralInstr | undefined, k: number) => o?.op === "local.get" && o.index === k;
const reject = (o: NeutralInstr | undefined) => o?.op === "br_if" && o.depth === 0;

// Every native initializer writes the mutable closure bag. No caller may reuse an existing closure as the first
// argument. Inspect the complete straight-line suffix. An initializer with a sixth operand takes a text: the method's
// identity or (#8327) the function's source, a literal, which a call builds if it is long, or (#9902) null.
function fresh(ops: NeutralInstr[], i: number, takesText: boolean) {
  const name = i - (takesText ? 5 : 4);
  if (
    ops[name]?.op !== "global.get" ||
    ops[name + 1]?.op !== "f64.const" ||
    ops[name + 2]?.op !== "i32.const" ||
    ops[name + 3]?.op !== "i32.const" ||
    (takesText && !["global.get", "call", "value.null", "object.null"].includes(ops[name + 4]!.op))
  )
    return;
  const last = ops[name - 1],
    prev = ops[name - 2];
  const allocation =
    last?.op === "local.tee" ? prev : prev?.op === "local.set" && local(last, prev.index) ? ops[name - 3] : undefined;
  return allocation?.op === "record.new" ? allocation : undefined;
}

function bind(mod: PhysicalModuleStorage<NeutralInstr>, slots: NativeReceiverSlots, cursor: Cursor) {
  const { initAscii, initFunctions, methodBag } = cursor;
  if (mod.imports.length || initAscii === undefined || !initFunctions.length || methodBag === undefined) return;
  const init = mod.functions[initAscii]!.body;
  const root = init[1];
  if (!local(init[0], 0) || root?.op !== "object.as" || root.nullable) return;
  const types = indexPhysicalTypes(mod.types).entries;
  const ids = canonicalTypes(mod.types, new Map(), { id: 0 });
  const resolves = (f: number) => physicalFunctionIndex(mod, f);
  const writer = (i: number) => i === initAscii || initFunctions.includes(i);
  const takesText = (i: number) => {
    const signature = types[mod.functions[i]!.typeIdx]?.definition;
    return signature?.kind === "func" && signature.params.length === 6;
  };
  if (
    mod.exports.some(({ desc }) => desc.kind === "func" && writer(desc.index)) ||
    mod.elements.some((e) => e.funcIndices.some((h) => writer(resolves(h)))) ||
    mod.declaredFuncRefs.some((h) => writer(resolves(h)))
  )
    return;

  // A cast to a final private subtype accepts canonical aliases as well. Track
  // bag writes through every ancestor and decline ambiguous tag layouts below.
  const closures = subtypesOf(types, ids, root.type);
  const bags = subtypesOf(types, ids, methodBag);
  let replaced = false;
  const methods = new Map<number, Tag | null>();
  const producers = new Map<number, number>();
  // An equivalent final Wasm struct accepts instances of any canonical alias.
  // Never infer its tag from the type alone. Check all allocation sites, including
  // constants. Only the private tagged allocator may construct a candidate class.
  const unsealed = new Set<number>();
  for (const g of mod.globals)
    for (const op of g.init) {
      if (op.op === "record.new") unsealed.add(ids[op.type]!);
    }
  for (const { typeIndex, definition } of types) {
    if (definition.kind === "struct" && !definition.final) unsealed.add(ids[typeIndex]!);
  }
  const writes = new Set<number>();
  const hints = new Map<number, Map<number, number | null>>();
  for (const f of cursor.functions) hints.set(f, new Map());
  // Only private, non-escaping callees are closed over their direct callers.
  const closed = new Set(cursor.functions.filter((i) => !mod.functions[i]!.exported));
  for (const { desc } of mod.exports) if (desc.kind === "func") closed.delete(desc.index);
  for (const e of mod.elements) for (const h of e.funcIndices) closed.delete(resolves(h));
  for (const h of mod.declaredFuncRefs) closed.delete(resolves(h));
  for (const g of mod.globals)
    for (const op of g.init) if (op.op === "function.value") closed.delete(resolves(op.function));
  const unknown = new Map<number, Set<number>>();
  for (const f of closed) unknown.set(f, new Set());
  const own = new Set([...cursor.functions, ...initFunctions, initAscii]);
  const calls = callersOf(mod, own);
  const holds = holdersOf(mod, own);
  for (const [owner, fn] of mod.functions.entries()) {
    // Counted here: writes to the parameters of the cursor's own functions, allocations with a tag, writes of a bag, and
    // every use of one of those functions.
    if (!own.has(owner) && !touchesRecords(fn.body) && !calls(fn.body) && !holds(fn.body)) continue;
    const pending = new Set([fn.body]);
    for (const ops of pending)
      for (let i = 0; i < ops.length; i++) {
        const o = ops[i]!;
        walkChildren(o, (c) => pending.add(c));
        if (o.op === "function.value") closed.delete(resolves(o.function));
        if (o.op === "local.set" || o.op === "local.tee") unknown.get(owner)?.add(o.index);
        if (o.op === "record.set" && o.field === BAG && closures.has(o.type)) {
          // A fresh bag of a disjoint type (e.g. after setPrototypeOf) cannot forge
          // a method identity. In that case the fast path must check the live bag.
          const replacement = ops[i - 1];
          if (!writer(owner) && replacement?.op === "record.new" && !bags.has(replacement.type)) {
            replaced = true;
            continue;
          }
          if (!writer(owner) || writes.has(owner) || ops !== fn.body) return;
          writes.add(owner);
          if (owner === initAscii) {
            const make = ops[i - 2];
            if (
              make?.op !== "record.new" ||
              make.type !== methodBag ||
              !local(ops[i - 3], 5) ||
              ops[i - 1]?.op !== "local.tee" ||
              ops.slice(2, i - 3).some((op) => !["object.null", "sequence.new_default", "i32.const"].includes(op.op))
            )
              return;
          }
        }
        if (o.op === "record.new") {
          const tag = privateMethodTag(o);
          if (
            !tag ||
            tag.type !== o.type ||
            tag.field !== HEADER ||
            ops[i - 1]?.op !== "i32.const" ||
            (ops[i - 1] as { value: number }).value !== tag.tag
          ) {
            unsealed.add(ids[o.type]!);
          }
          if (tag) {
            producers.set(tag.tag, (producers.get(tag.tag) ?? 0) + 1);
            const literal = ops[i + 6],
              call = ops[i + 7],
              number = ops[i - 1];
            if (
              tag.field !== HEADER ||
              number?.op !== "i32.const" ||
              number.value !== tag.tag ||
              ops[i + 1]?.op !== "local.tee" ||
              call?.op !== "call" ||
              resolves(call.funcIdx) !== initAscii ||
              fresh(ops, i + 7, true) !== o ||
              literal?.op !== "global.get" ||
              !literalPropertyKey(mod.globals[literal.index], slots.hashedString)
            )
              continue;
            methods.set(literal.index, methods.has(literal.index) ? null : tag);
          }
        }
        if (o.op !== "call" && o.op !== "return_call" && o.op !== "function.value") continue;
        const callee = resolves(o.op === "function.value" ? o.function : o.funcIdx);
        if (writer(callee) && (o.op !== "call" || !fresh(ops, i, takesText(callee)))) return;
        const inputs = hints.get(callee);
        if (o.op !== "call") closed.delete(callee);
        if (!inputs || o.op !== "call") continue;
        const sig = types[mod.functions[callee]!.typeIdx]?.definition;
        if (sig?.kind !== "func") continue;
        // Only a closed, unwritten parameter with one immutable source can omit the expected identity guard.
        let j = i;
        for (let p = sig.params.length - 1; p >= 0; p--) {
          while (ops[j - 1]?.op === "local.tee") j--;
          const arg = ops[--j];
          if (arg?.op !== "global.get") unknown.get(callee)?.add(p);
          if (arg?.op === "global.get") {
            const prev = inputs.get(p);
            inputs.set(p, prev === undefined || prev === arg.index ? arg.index : null);
          } else if (arg?.op !== "local.get" && arg?.op !== "i32.const" && arg?.op !== "object.null") {
            for (let k = 0; k < p; k++) unknown.get(callee)?.add(k);
            break;
          }
        }
      }
  }
  if (!writes.has(initAscii) || !methods.size) return;
  for (const [literal, tag] of methods) {
    if (!tag || producers.get(tag.tag) !== 1 || unsealed.has(ids[tag.type]!)) methods.delete(literal);
  }
  return { methods, hints, root: root.type, closed, unknown, replaced, methodBag };
}

export function cursorMethodTags(mod: PhysicalModuleStorage<NeutralInstr>, slots: NativeReceiverSlots) {
  const cursor = slots.cursor;
  const proof = cursor && bind(mod, slots, cursor);
  if (!proof || !cursor) return;
  return (fn: number, ops: NeutralInstr[], i: number) => {
    const a = ops.slice(i, i + 18);
    const [
      save,
      rootTest,
      ,
      exit,
      read,
      rootCast,
      bag,
      store,
      bagTest,
      ,
      decline,
      reload,
      bagCast,
      source,
      expected,
      call,
      ,
      failed,
    ] = a;
    const { root } = proof;
    if (
      save?.op !== "local.tee" ||
      rootTest?.op !== "object.is" ||
      rootTest.type !== root ||
      a[2]?.op !== "i32.eqz" ||
      !reject(exit) ||
      !local(read, save.index) ||
      rootCast?.op !== "object.as" ||
      rootCast.nullable ||
      rootCast.type !== root ||
      bag?.op !== "record.get" ||
      bag.type !== root ||
      bag.field !== BAG ||
      store?.op !== "local.tee" ||
      store.index !== save.index ||
      bagTest?.op !== "object.is" ||
      bagTest.type !== cursor.methodBag ||
      a[9]?.op !== "i32.eqz" ||
      !reject(decline) ||
      !local(reload, save.index) ||
      bagCast?.op !== "object.as" ||
      bagCast.nullable ||
      bagCast.type !== cursor.methodBag ||
      source?.op !== "record.get" ||
      source.type !== cursor.methodBag ||
      source.field !== cursor.firstSlot ||
      expected?.op !== "local.get" ||
      expected.index === save.index ||
      call?.op !== "call" ||
      physicalFunctionIndex(mod, call.funcIdx) !== cursor.sameValue ||
      a[16]?.op !== "i32.eqz" ||
      !reject(failed)
    )
      return;
    const literal = proof.hints.get(fn)?.get(expected.index);
    if (literal == null) return;
    const tag = proof.methods.get(literal);
    if (!tag) return;
    const value = save.index;
    const closed = proof.closed.has(fn) && proof.unknown.get(fn)?.has(expected.index) === false;
    const guard = (local: number): NeutralInstr[] => [
      get(local),
      objectIs(tag.type),
      eqz,
      miss,
      get(local),
      objectAs(tag.type),
      recordGet(tag.type, tag.field),
      n(tag.tag),
      { op: "i32.ne" },
      miss,
      ...(proof.replaced ? [get(local), rootCast, bag, objectIs(proof.methodBag), eqz, miss] : []),
    ];
    const fast: NeutralInstr[] = [
      ...(closed
        ? []
        : ([
            expected,
            objectIs(slots.hashedString),
            eqz,
            miss,
            expected,
            objectAs(slots.hashedString),
            { op: "global.get", index: literal },
            objectAs(slots.hashedString),
            { op: "object.same" },
            eqz,
            miss,
          ] as NeutralInstr[])),
      ...guard(value),
      // Preserve the original scratch value on exit even if a future consumer reads it.
      get(value),
      rootCast,
      bag,
      set(value),
      { op: "br", depth: 1 },
    ];
    const slow = a.slice(1).map((op): NeutralInstr => (op.op === "br_if" ? { ...op, depth: 1 } : op));
    const body: NeutralInstr[] = [
      set(value),
      { op: "block", blockType: empty, body: [{ op: "block", blockType: empty, body: fast }, get(value), ...slow] },
    ];
    return {
      body,
      closureRoot: root,
      consumed: a.length,
      closed,
      value,
      guard,
      restore: [get(value), rootCast, bag, set(value)],
    };
  };
}
