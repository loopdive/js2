// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import { isLocalAccess, walkChildren, rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

type Helpers = NonNullable<InvocationContextSlots["booleanDemand"]>;
const bit: ValType = { kind: "i32" };

/** A lifted method has self in slot zero, followed by its source parameters
 * and then its live invocation context. Only inspect the source parameters.
 * A branch to the implicit function label can bypass an explicit return. */
export function predicateShape(
  mod: PhysicalModuleStorage<NeutralInstr>,
  body: NeutralInstr[],
  arity: number,
  helpers: Helpers,
) {
  const check = physicalFunctionIndex(mod, helpers.check);
  const box = physicalFunctionIndex(mod, helpers.box);
  const calls = directCallMatcher(mod);
  const parameters = new Set<number>();
  const invalid = new Set<number>();
  const repeated = new Set<number>();
  let returns = 0,
    tail = false;
  let boxed = body.at(-1)?.op === "return" || body.at(-1)?.op === "unreachable";
  const depths = new WeakMap<NeutralInstr[], number>();
  function visit(ops: NeutralInstr[], depth: number) {
    // Shared arms can reach the function label at different depths.
    if ((depths.get(ops) ?? Infinity) <= depth) return;
    depths.set(ops, depth);
    for (let j = 0; j < ops.length; j++) {
      const op = ops[j]!;
      if (isLocalAccess(op) && op.index > 0 && op.index <= arity) {
        if (op.op === "local.get" && calls(ops[j + 1], check)) {
          if (parameters.has(op.index)) repeated.add(op.index);
          parameters.add(op.index);
        } else invalid.add(op.index);
      }
      if (op.op === "return") {
        returns++;
        if (!calls(ops[j - 1], box)) boxed = false;
      }
      if (op.op === "return_call") tail = true;
      if (op.op === "try_table" || op.op === "br_table" || ("depth" in op && op.depth >= depth)) boxed = false;
      walkChildren(op, (child) => visit(child, depth + 1));
    }
  }
  visit(body, 0);
  // A tail cycle through the public adapter must not accumulate stack frames.
  if (tail) return;
  for (const i of invalid) parameters.delete(i);
  const result = boxed && returns > 0;
  if (!result && !parameters.size) return;
  return {
    parameters,
    repeated: [...parameters].some((i) => repeated.has(i)),
    result,
    check,
    box,
    boxedInput: (arity: number, prev?: NeutralInstr) => parameters.has(arity) && calls(prev, box),
    consumes: (op?: NeutralInstr) => result && calls(op, check),
  };
}

export type PredicateShape = NonNullable<ReturnType<typeof predicateShape>>;

/** Keep the original table/closure ABI at its original index. Move the
 * already-rewritten body to a private entry. The interned box selects a
 * singleton from any nonzero input, so normalize the returned bit. */
export function movePredicate(fn: WasmFunction<NeutralInstr>, sig: FuncTypeDef, shape: PredicateShape, index: number) {
  const { parameters, result, check, box } = shape;
  const cache = new WeakMap<NeutralInstr[], NeutralInstr[]>();
  function project(ops: NeutralInstr[]): NeutralInstr[] {
    const prior = cache.get(ops);
    if (prior) return prior;
    const out: NeutralInstr[] = [];
    cache.set(ops, out);
    for (let j = 0; j < ops.length; j++) {
      const op = ops[j]!;
      if (op.op === "local.get" && parameters.has(op.index)) {
        out.push(op);
        j++;
      } else if (result && op.op === "call" && ops[j + 1]?.op === "return") {
        out.push({ op: "i32.eqz" }, { op: "i32.eqz" });
      } else out.push(rewriteChildren(op, project));
    }
    return out;
  }
  const adapter: NeutralInstr[] = [];
  for (const i of sig.params.keys()) {
    adapter.push({ op: "local.get", index: i });
    if (parameters.has(i)) adapter.push({ op: "call", funcIdx: check });
  }
  adapter.push({ op: "call", funcIdx: index });
  if (result) adapter.push({ op: "call", funcIdx: box });
  const type: FuncTypeDef = {
    kind: "func",
    params: sig.params.map((p, i) => (parameters.has(i) ? bit : p)),
    results: result ? [bit] : sig.results,
  };
  return { adapter: { ...fn, body: adapter, locals: [] }, type, body: project(fn.body) };
}
