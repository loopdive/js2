// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { importCount } from "../../../wasm/physical/validate-module.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import {
  combinedCreate,
  DIRECT_DOM,
  DOM_BUFFER as B,
  DOM_CALLS,
  DOM_LITERALS,
  type DirectDom,
} from "../../../shared/contracts/direct-dom.js";
import { JS_STRING_MODULE } from "../../../shared/contracts/text-copy-abi.js";
import type { HostFunction } from "../host-functions.js";

const REF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
type Host = HostFunction & { provenance?: typeof DIRECT_DOM };

// Keep control in Wasm and amortize the import across a bounded run of
// identical, effect-only initializations. A read always runs individually.
const BATCH = 16;

function domLiterals(buffered: boolean) {
  const literals = new Map<string, number>();
  const literal = (name: string) => {
    if (!literals.has(name)) literals.set(name, literals.size);
    return literals.get(name)!;
  };
  const references = new Set<Instr>();
  const load = (index: number): Instr => {
    const read: Instr = { op: "global.get", index };
    references.add(read);
    return read;
  };
  // The global space becomes final after clocks and mailboxes have taken their slots.
  // Move shared instruction objects once even when they occur in several bodies.
  const finish = (module: PhysicalModuleStorage) => {
    if (!references.size) return;
    if (buffered) {
      if (!module.memories.length) module.memories = [{ min: 1, max: 1 }];
      if (module.memories[0]!.shared || importCount(module, "memory"))
        throw Error("DOM commands require private memory");
      module.exports.push({ name: B.memory, desc: { kind: "memory", index: 0 } });
    }
    const first = importCount(module, "global");
    const seen = new Set<Instr>();
    const lists = new Set<readonly Instr[]>();
    const shift = (i: Instr) => {
      if ((i.op !== "global.get" && i.op !== "global.set") || seen.has(i)) return;
      seen.add(i);
      if (references.has(i)) i.index += first;
      else if (i.index >= first) i.index += literals.size;
    };
    for (const fn of module.functions) walkInstructionDag(fn.body, shift, lists);
    for (const g of module.globals) walkInstructionDag(g.init, shift, lists);
    module.exports = module.exports.map((e) =>
      e.desc.kind === "global" && e.desc.index >= first
        ? { ...e, desc: { ...e.desc, index: e.desc.index + literals.size } }
        : e,
    );
    for (const name of literals.keys())
      module.imports.push({ module: DOM_LITERALS, name, desc: { kind: "global", type: REF, mutable: false } });
  };
  return { literal, load, finish };
}

/** Extend the page service with exactly the imports the sequence uses. Each invocation gets its own locals. */
export function directDomService(plan: DirectDom) {
  const { tag, writes, read, children, repeat = 1 } = plan;
  const hosts: Host[] = [];
  const slot = (host: Host) => {
    const old = hosts.findIndex((h) => h.module === host.module && h.name === host.name);
    return old >= 0 ? old : hosts.push(host) - 1;
  };
  const call = (name: keyof typeof DOM_CALLS) =>
    slot({
      module: "env",
      name,
      params: DOM_CALLS[name].params.map((kind) => ({ kind })),
      results: DOM_CALLS[name].results.map((kind) => ({ kind })),
      provenance: DIRECT_DOM,
    });
  const fused = combinedCreate(plan);
  const dynamic = plan.dynamic;
  const buffered = dynamic?.buffered;
  const { literal, load, finish } = domLiterals(!!buffered);
  const create = call(buffered ? "Document_flush" : (fused ?? "Document_createElement"));
  const names: string[] = [];
  const id = (s: string) => {
    if (!buffered) return literal(s);
    let at = names.indexOf(s);
    if (at < 0) at = names.push(s) - 1;
    return at;
  };
  const tagId = id(tag);
  const commands = (dynamic?.writes ?? []).map((w) => ({
    guard: w.guard,
    key: w.key === undefined ? undefined : id(w.key),
    value: id(w.value),
    index: w.index,
    at: buffered ? undefined : call(w.key === undefined ? "Node_set_textContent" : "Element_setAttribute"),
  }));
  const indexText = !buffered && commands.some((c) => c.index) ? call("DOM_indexText") : undefined;
  const pool = buffered ? literal(JSON.stringify(names)) : undefined;
  const args = [tagId];
  if (fused) {
    for (const action of writes) args.push(...action.args.map(literal));
    if (read !== undefined) args.push(literal(read));
  }
  const actions = (fused ? [] : writes).map((action) => ({
    ...(action.member === "textContent" && action.append
      ? {
          get: call("Element_get_textContent"),
          concat: slot({
            module: JS_STRING_MODULE,
            name: "concat",
            params: [REF, REF],
            results: [{ kind: "ref_extern" }],
          }),
        }
      : {}),
    at: call(action.member === "setAttribute" ? "Element_setAttribute" : "Node_set_textContent"),
    args: action.args.map(literal),
  }));
  const append = children && {
    at: call(plan.batching ? "Document_appendNew" : "Node_appendChild"),
    tag: literal(children.tag),
    count: children.count,
  };
  const check =
    read === undefined
      ? undefined
      : {
          key: literal(read),
          get: fused ? undefined : call("Element_getAttribute"),
          length: slot({ module: JS_STRING_MODULE, name: "length", params: [REF], results: [I32] }),
        };
  return {
    finish,
    hosts: () => hosts,
    code: (indices: readonly number[]) => {
      const invoke = (at: number): Instr => ({ op: "call", funcIdx: indices[at]! });
      const body: Instr[] = [];
      let needsCounter = false;
      const repeatCalls = (count: number, size: number, emit: (n: number) => Instr[]) => {
        const full = Math.floor(count / size);
        if (full > 1) {
          needsCounter = true;
          body.push(
            { op: "i32.const", value: full },
            { op: "local.set", index: 2 },
            {
              op: "loop",
              blockType: { kind: "empty" },
              body: [
                ...emit(size),
                { op: "local.get", index: 2 },
                { op: "i32.const", value: 1 },
                { op: "i32.sub" },
                { op: "local.tee", index: 2 },
                { op: "br_if", depth: 0 },
              ],
            },
          );
        } else if (full) body.push(...emit(size));
        if (count % size) body.push(...emit(count % size));
      };
      if (dynamic) {
        const { bits, loop } = dynamic;
        // Allow one high byte after the last three-byte store.
        const capacity = loop ? Math.min(BATCH, Math.floor((B.stride - 9) / (3 * (commands.length + 1)))) : 1;
        const num = (value: number): Instr => ({ op: "i32.const", value });
        const get = (index: number): Instr => ({ op: "local.get", index });
        const put = (index: number): Instr => ({ op: "local.set", index });
        const frame = 2,
          cursor = 3,
          mask = 4,
          counter = 5;
        if (bits) body.push(get(0), { op: "i64.trunc_sat_f64_s" }, { op: "i32.wrap_i64" }, put(mask));
        body.push(
          get(0),
          { op: "f64.const", value: 2 ** bits },
          { op: "f64.div" },
          { op: "i32.trunc_f64_u" },
          put(counter),
        );
        if (buffered) {
          // The nested invocation of a synchronous DOM callback must not
          // overwrite a packet currently being decoded by the host.
          body.push(
            num(0),
            { op: "i32.load", align: 2, offset: B.cursor },
            put(frame),
            get(frame),
            num(B.end - B.start - B.stride),
            { op: "i32.gt_u" },
            { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
            get(frame),
            num(B.start),
            { op: "i32.add" },
            put(frame),
          );
          const begin: Instr[] = [
            get(frame),
            get(counter),
            { op: "i32.store", align: 2, offset: 0 },
            get(frame),
            num(8),
            { op: "i32.add" },
            put(cursor),
          ];
          if (loop && capacity > 1) {
            body.push(
              get(counter),
              num(loop.first | 0),
              { op: "i32.sub" },
              num(capacity),
              { op: "i32.rem_u" },
              {
                op: "if",
                blockType: { kind: "empty" },
                then: [
                  get(frame),
                  { op: "i32.load8_u", align: 0, offset: 4 },
                  put(cursor),
                  get(cursor),
                  num(B.stride - 1 - 3 * (commands.length + 1)),
                  { op: "i32.gt_u" },
                  { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
                  get(frame),
                  get(cursor),
                  { op: "i32.add" },
                  put(cursor),
                ],
                else: begin,
              },
            );
          } else body.push(...begin);
          body.push(
            get(cursor),
            num(B.create | (tagId << 8)),
            { op: "i32.store", align: 0, offset: 0 },
            get(cursor),
            num(3),
            { op: "i32.add" },
            put(cursor),
          );
        } else body.push(load(tagId), invoke(create), put(1));
        for (const entry of commands) {
          const { guard, key, value, index, at } = entry;
          const ops: Instr[] = [];
          if (buffered) {
            const op = key === undefined ? (index ? B.textIndex : B.text) : index ? B.setIndex : B.set;
            // Three little-endian bytes per command. The high byte is
            // overwritten by the next record, or stays outside the sent range.
            ops.push(
              get(cursor),
              num(op | ((key ?? 0) << 8) | (value << 16)),
              { op: "i32.store", align: 0, offset: 0 },
              get(cursor),
              num(3),
              { op: "i32.add" },
              put(cursor),
            );
          } else {
            ops.push(get(1));
            if (key !== undefined) ops.push(load(key));
            ops.push(load(value));
            if (index) ops.push(get(counter), invoke(indexText!));
            ops.push(invoke(at!));
          }
          if (guard) {
            body.push(get(mask), num(2 ** (Math.abs(guard) - 1)), { op: "i32.and" });
            if (guard < 0) body.push({ op: "i32.eqz" });
            body.push({ op: "if", blockType: { kind: "empty" }, then: ops });
          } else body.push(...ops);
        }
        if (buffered) {
          // An observable operation may only follow a synchronous flush.
          // Only a proven closed loop can carry a packet into the next iteration.
          const flush: Instr[] = [get(frame), get(cursor), load(pool!), invoke(create), put(1)];
          if (loop && capacity > 1) {
            body.push(
              get(counter),
              num(loop.last | 0),
              { op: "i32.eq" },
              get(counter),
              num(loop.first | 0),
              { op: "i32.sub" },
              num(capacity),
              { op: "i32.rem_u" },
              num(capacity - 1),
              { op: "i32.eq" },
              { op: "i32.or" },
              {
                op: "if",
                blockType: { kind: "empty" },
                then: flush,
                else: [
                  get(frame),
                  get(cursor),
                  get(frame),
                  { op: "i32.sub" },
                  { op: "i32.store8", align: 0, offset: 4 },
                ],
              },
            );
          } else body.push(...flush);
        }
      } else {
        if (fused && !check)
          repeatCalls(repeat, BATCH, (n) => [...args.map(load), { op: "i32.const", value: n }, invoke(create)]);
        else body.push(...args.map(load), invoke(create));
        if (!fused) body.push({ op: "local.set", index: 1 });
      }
      for (const action of actions) {
        body.push({ op: "local.get", index: 1 });
        if (action.get !== undefined) body.push({ op: "local.get", index: 1 }, invoke(action.get));
        body.push(...action.args.map(load));
        if (action.concat !== undefined) body.push(invoke(action.concat));
        body.push(invoke(action.at));
      }
      if (append)
        repeatCalls(append.count, plan.batching ? BATCH : 1, (n) => [
          { op: "local.get", index: 1 },
          load(append.tag),
          plan.batching ? { op: "i32.const", value: n } : invoke(create),
          invoke(append.at),
        ]);
      if (!check) body.push({ op: "f64.const", value: 0 });
      else {
        if (check.get !== undefined) body.push({ op: "local.get", index: 1 }, load(check.key), invoke(check.get));
        body.push(
          { op: "local.tee", index: 1 },
          { op: "ref.is_null" },
          {
            op: "if",
            blockType: { kind: "val", type: { kind: "f64" } },
            then: [{ op: "f64.const", value: -1 }],
            else: [{ op: "local.get", index: 1 }, invoke(check.length), { op: "f64.convert_i32_u" }],
          },
        );
      }
      return {
        locals: [
          { name: "pageValue", type: REF },
          ...(dynamic
            ? ["frame", "cursor", "mask", "counter"].map((name) => ({ name, type: I32 }))
            : needsCounter
              ? [{ name: "remaining", type: I32 }]
              : []),
        ],
        body,
      };
    },
  };
}
