// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { localGet as get, localSet as set, i32Const as n } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";

// Extract the stack-neutral lookup sequence. Its only nonlocal continuation is
// the enclosing cursor's rejection. Return every written local on either exit.
const cache = new WeakMap<PhysicalModuleStorage<NeutralInstr>, Map<string, number>>();
export function outline(
  mod: PhysicalModuleStorage<NeutralInstr>,
  fn: number,
  slow: NeutralInstr[],
  locals: readonly { type: ValType }[],
  status: number,
  key: number,
  own: number,
  parent: number,
) {
  const types = indexPhysicalTypes(mod.types).entries;
  const sig = types[mod.functions[fn]!.typeIdx]!.definition;
  if (sig.kind !== "func") return;
  const args = new Map<number, number>(),
    written = new Set<number>();
  let ok = true;
  const map = (ops: NeutralInstr[], depth: number): NeutralInstr[] =>
    ops.map((o): NeutralInstr => {
      if (o.op === "global.get" && o.index === key) return get(0);
      if (o.op === "i32.const" && (o.value === own || o.value === parent)) return get(o.value === own ? 1 : 2);
      switch (o.op) {
        case "local.get":
        case "local.set":
        case "local.tee": {
          if (o.op !== "local.get") written.add(o.index);
          if (!args.has(o.index)) args.set(o.index, args.size + 3);
          return { ...o, index: args.get(o.index)! };
        }
        case "block":
          return { ...o, body: map(o.body, depth + 1) };
        case "if":
          return { ...o, then: map(o.then, depth + 1), ...(o.else ? { else: map(o.else, depth + 1) } : {}) };
        case "br":
        case "br_if":
          if (o.depth > depth) ok = false;
          return o;
        case "object.null":
        case "object.as":
        case "object.is":
        case "object.is_null":
        case "object.non_null":
        case "record.get":
        case "sequence.get":
        case "object.same":
        case "value.to_object":
        case "global.get":
        case "i32.const":
        case "i32.and":
        case "i32.ne":
        case "i32.eqz":
        case "call":
          return o;
        default:
          ok = false;
          return o;
      }
    });
  const body = map(slow, 0);
  if (!ok || own <= 3 || parent <= 3) return;
  const inputs = [...args.keys()],
    outputs = [...written];
  const type = (i: number): ValType | undefined => sig.params[i] ?? locals[i - sig.params.length]?.type;
  for (const i of inputs) {
    const t = type(i);
    if (!t || (i >= sig.params.length && (t.kind === "ref" || t.kind === "ref_extern"))) return;
  }
  const params: ValType[] = [{ kind: "anyref" }, { kind: "i32" }, { kind: "i32" }, ...inputs.map((i) => type(i)!)];
  const returns: ValType[] = [...outputs.map((i) => type(i)!), { kind: "i32" }];
  const id = JSON.stringify([params, returns, body, outputs.map((i) => args.get(i))]);
  const registry = cache.get(mod) ?? new Map<string, number>();
  cache.set(mod, registry);
  let funcIdx = registry.get(id);
  if (funcIdx === undefined) {
    const typeIdx = types.length;
    funcIdx = mod.functions.length;
    registry.set(id, funcIdx);
    mod.types.push({ kind: "func", params, results: returns });
    const results = outputs.map((i) => get(args.get(i)!));
    mod.functions.push({
      name: "__resume_method_region_" + fn,
      exported: false,
      locals: [],
      typeIdx,
      body: [
        { op: "block", blockType: { kind: "empty" }, body: [...body, ...results, n(0), { op: "return" }] },
        ...results,
        n(1),
      ],
    });
  }
  const seq: NeutralInstr[] = [
    { op: "global.get", index: key },
    n(own),
    n(parent),
    ...inputs.map((i) => get(i)),
    { op: "call", funcIdx },
    set(status),
    ...outputs.reverse().map((i) => set(i)),
    get(status),
    { op: "br_if", depth: 1 },
  ];
  return seq;
}
