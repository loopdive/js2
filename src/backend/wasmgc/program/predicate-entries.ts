// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { ValType } from "../../../wasm/model/instructions.js";
import type { LoweredInstr, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncTypeDef, InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import { isTailCall, isLocalAccess, walkChildren, rewriteChildren } from "../../../wasm/model/instruction-walk.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { PackedStorage } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { STABLE_FUNC_BASE } from "../../../wasm/physical/function-handles.js";
import type { TypedStorage } from "./closed-projection.js";

type Helpers = NonNullable<InvocationContextSlots["booleanDemand"]>;
const bit: ValType = { kind: "i32" };

/** Tells the instructions that give the undefined of `global`. `bodyOf` has the instructions of a function. */
function undefinedSource(
  mod: TypedStorage & { readonly globals: readonly { readonly mutable: boolean }[] },
  global: number | undefined,
  bodyOf: (position: number) => readonly LoweredInstr[],
) {
  if (global === undefined || mod.globals[global]?.mutable !== false) return () => false;
  const types = indexPhysicalTypes(mod.types).entries;
  const originalCount = mod.functions.length + mod.imports.filter(({ desc }) => desc.kind === "func").length;
  const constant = (op: LoweredInstr | undefined) => op?.op === "global.get" && op.index === global;
  const known = new Map<number, boolean>();
  return (op: LoweredInstr | undefined) => {
    if (constant(op)) return true;
    if (op?.op !== "call" || (op.funcIdx >= originalCount && op.funcIdx < STABLE_FUNC_BASE)) return false;
    const target = physicalFunctionIndex(mod, op.funcIdx);
    const previous = known.get(target);
    if (previous !== undefined) return previous;
    const fn = mod.functions[target];
    const type = fn && types[fn.typeIdx]?.definition;
    const [only, ...others] = type?.kind === "func" ? bodyOf(target) : [];
    const matches =
      type?.kind === "func" &&
      type.params.length === 0 &&
      type.results.length === 1 &&
      type.results[0]?.kind === "anyref" &&
      others.length === 0 &&
      constant(only);
    known.set(target, matches);
    return matches;
  };
}

export const predicateUndefinedSource = (mod: PhysicalModuleStorage<NeutralInstr>, global: number | undefined) =>
  undefinedSource(mod, global, (position) => mod.functions[position]!.body);

/** {@link predicateUndefinedSource} for the rows of code in columns. */
export function undefinedRows(mod: PackedStorage, global: number | undefined): (row: number) => boolean {
  const { code, functions } = mod;
  const isUndefined = undefinedSource(mod, global, (position) => code.shallowOps(functions[position]!.list));
  return (row) => (code.is(row, "call") || code.is(row, "global.get")) && isUndefined(code.shallow(row));
}

function fitsTruthProjection(body: NeutralInstr[]): boolean {
  // Count occurrences, including shared arms that will each be encoded.
  const pending = [body];
  let budget = 512;
  while (pending.length) {
    for (const op of pending.pop()!) {
      if (--budget < 0) return false;
      walkChildren(op, (ops) => pending.push(ops));
    }
  }
  return true;
}

/** A lifted method has self in slot zero, followed by its source parameters
 * and then its live invocation context. Only inspect the source parameters.
 * A branch to the implicit function label can bypass an explicit return. */
export function predicateShape(
  mod: PhysicalModuleStorage<NeutralInstr>,
  body: NeutralInstr[],
  arity: number,
  helpers: Helpers,
  isUndefined: (op: NeutralInstr | undefined) => boolean = () => false,
  forwards: (op: NeutralInstr | undefined) => boolean = () => false,
) {
  const check = physicalFunctionIndex(mod, helpers.check);
  const box = physicalFunctionIndex(mod, helpers.box);
  const calls = directCallMatcher(mod);
  const parameters = new Set<number>();
  const invalid = new Set<number>();
  const repeated = new Set<number>();
  let returns = 0,
    boxedReturns = 0,
    forwardedReturns = 0,
    maybeUndefined = false,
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
        if (calls(ops[j - 1], box)) boxedReturns++;
        else if (isUndefined(ops[j - 1])) maybeUndefined = true;
        else if (forwards(ops[j - 1])) forwardedReturns++;
        else boxed = false;
      }
      if (isTailCall(op)) tail = true;
      if (op.op === "try_table" || op.op === "br_table" || ("depth" in op && op.depth >= depth)) boxed = false;
      walkChildren(op, (child) => visit(child, depth + 1));
    }
  }
  visit(body, 0);
  // A tail cycle through the public adapter must not accumulate stack frames.
  if (tail) return;
  for (const i of invalid) parameters.delete(i);
  const result = boxed && returns > 0 && !maybeUndefined && !forwardedReturns;
  // A mixed or forwarded result can use a truth-only private entry. Every
  // escaping return keeps the original JS value, including dispatcher misses.
  const truthOnly =
    boxed && (forwardedReturns > 0 || (boxedReturns > 0 && maybeUndefined)) && fitsTruthProjection(body);
  if (!result && !truthOnly && !parameters.size) return;
  return {
    parameters,
    repeated: [...parameters].some((i) => repeated.has(i)),
    result,
    truthOnly,
    forwarded: forwardedReturns > 0,
    isUndefined,
    // The projected body can already name wrappers appended to the output
    // table. Match the reserved box without resolving those new indices.
    isBox: (op: NeutralInstr | undefined) => op?.op === "call" && (op.funcIdx === box || op.funcIdx === helpers.box),
    check,
    box,
    boxedInput: (arity: number, prev?: NeutralInstr) => parameters.has(arity) && calls(prev, box),
    consumes: (op?: NeutralInstr) => (result || truthOnly) && calls(op, check),
  };
}

export type PredicateShape = NonNullable<ReturnType<typeof predicateShape>>;

/** Keep the original table/closure ABI at its original index. Move the
 * already-rewritten body to a private entry. The interned box selects a
 * singleton from any nonzero input, so normalize the returned bit. */
export function movePredicate(
  fn: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  shape: PredicateShape,
  index: number,
  truthOnly = false,
  forward: (op: NeutralInstr) => NeutralInstr | undefined = () => undefined,
) {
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
      } else if ((result || truthOnly) && ops[j + 1]?.op === "return") {
        if (shape.isBox(op)) out.push({ op: "i32.eqz" }, { op: "i32.eqz" });
        else if (truthOnly && shape.isUndefined(op)) out.push({ op: "i32.const", value: 0 });
        else {
          const forwarded = forward(op);
          if (forwarded) out.push(forwarded);
          else out.push(rewriteChildren(op, project), { op: "call", funcIdx: check });
        }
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
    results: result || truthOnly ? [bit] : sig.results,
  };
  return { adapter: { ...fn, body: adapter, locals: [] }, type, body: project(fn.body) };
}
