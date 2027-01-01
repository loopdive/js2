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
import { freeName } from "./function-names.js";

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
    if (type?.kind !== "func" || type.params.length || type.results.length !== 1 || type.results[0]?.kind !== "anyref")
      return false;
    const body = bodyOf(target);
    const matches = body.length === 1 && constant(body[0]);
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
 * and then its live invocation context. A direct call supplies its own range.
 * A branch to the implicit function label can bypass an explicit return. */
export function predicateShape(
  mod: PhysicalModuleStorage<NeutralInstr>,
  body: NeutralInstr[],
  range: number | readonly [number, number],
  helpers: Helpers,
  isUndefined: (op: NeutralInstr | undefined) => boolean = () => false,
  forwards: (op: NeutralInstr | undefined) => boolean = () => false,
) {
  const direct = typeof range !== "number";
  const [first, last] = direct ? range : [1, range];
  const check = physicalFunctionIndex(mod, helpers.check);
  const box = physicalFunctionIndex(mod, helpers.box);
  const calls = directCallMatcher(mod);
  const parameters = new Set<number>();
  const invalid = new Set<number>();
  const repeated = new Set<number>();
  const needsBit = new Set<number>();
  let returns = 0,
    boxedReturns = 0,
    forwardedReturns = 0,
    maybeUndefined = false,
    properTail = false,
    tail = false;
  let boxed = !direct && (body.at(-1)?.op === "return" || body.at(-1)?.op === "unreachable");
  const depths = new WeakMap<NeutralInstr[], number>();
  function visit(ops: NeutralInstr[], depth: number) {
    // Shared arms can reach the function label at different depths.
    if ((depths.get(ops) ?? Infinity) <= depth) return;
    depths.set(ops, depth);
    for (let j = 0; j < ops.length; j++) {
      const op = ops[j]!;
      if (isLocalAccess(op) && op.index >= first && op.index <= last) {
        if (op.op === "local.get" && calls(ops[j + 1], check)) {
          if (parameters.has(op.index)) repeated.add(op.index);
          parameters.add(op.index);
          // Branches and eqz distinguish zero from nonzero exactly like the
          // interned Boolean constructor. Other uses may need a canonical 1.
          const use = ops[j + 2]?.op;
          if (use !== "if" && use !== "br_if" && use !== "i32.eqz") needsBit.add(op.index);
        } else invalid.add(op.index);
      }
      if (direct && op.op === "return") properTail ||= !!op.properTail;
      else if (op.op === "return") {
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
    direct,
    properTail,
    parameters,
    needsBit,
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
    consumes: (op?: NeutralInstr) => (result || truthOnly) && calls(op, check),
  };
}

export type PredicateShape = NonNullable<ReturnType<typeof predicateShape>>;

function boxedConstant(shape: PredicateShape, ops: NeutralInstr[], assignment: number): NeutralInstr | undefined {
  const source = ops[assignment - 2];
  if (source?.op === "i32.const" && shape.isBox(ops[assignment - 1]))
    return { op: "i32.const", value: Number((source.value | 0) !== 0) };
}

// Only an earlier assignment in this same instruction list dominates the
// read. Calls cannot write a caller's Wasm locals. A write in any nested
// arm (including a loop or handler) kills the fact for the whole join.
function savedBoolean(shape: PredicateShape, ops: NeutralInstr[], at: number, index: number) {
  const writes = (op: NeutralInstr) => (op.op === "local.set" || op.op === "local.tee") && op.index === index;
  let budget = 48;
  function preserves(op: NeutralInstr): boolean {
    if (--budget < 0 || writes(op)) return false;
    let clean = true;
    walkChildren(op, (body) => {
      clean &&= body.every(preserves);
    });
    return clean;
  }
  for (let j = at - 1; j >= 2; j--) {
    const op = ops[j]!;
    if (writes(op)) return boxedConstant(shape, ops, j);
    if (!preserves(op)) return;
  }
}

/** Return one-based source parameters carried as bits by this call. Walk only
 * a straight suffix of independent stack producers. Each box occupies one
 * argument position. Normalize there only when a consumer needs 0 or 1.
 * A tee can have later readers. Preserve its boxed assignment even when
 * the immediate argument and rereads all use the known bit. */
export function projectPredicateInputs(shape: PredicateShape | undefined, arity: number, out: NeutralInstr[]) {
  const inputs: number[] = [];
  if (!shape?.parameters.size) return inputs;
  let j = out.length - 1;
  for (let i = arity; i > 0 && j >= 0; i--) {
    const op = out[j]!;
    if (shape.isBox(op)) {
      if (shape.parameters.has(i)) {
        inputs.push(i);
        if (shape.needsBit.has(i)) out.splice(j, 1, { op: "i32.eqz" }, { op: "i32.eqz" });
        else out.splice(j, 1);
      }
      const source = out[--j];
      if (source?.op !== "local.get" && source?.op !== "i32.const") break;
    } else if (op.op === "local.tee") {
      const bit = boxedConstant(shape, out, j);
      if (!bit) break;
      if (shape.parameters.has(i)) {
        inputs.push(i);
        out.splice(j, 1, { op: "local.set", index: op.index }, bit);
      }
      j -= 2;
    } else if (op.op === "local.get") {
      const bit = shape.parameters.has(i) && savedBoolean(shape, out, j, op.index);
      if (bit) {
        inputs.push(i);
        out[j] = bit;
      }
    } else if (op.op !== "global.get" && op.op !== "object.null") break;
    j--;
  }
  return inputs;
}

/** Keep the original table/closure ABI at its original index. Move the
 * already-rewritten body to a private entry. The interned box selects a
 * singleton from any nonzero input, so normalize the returned bit. */
export function movePredicate(
  fn: WasmFunction<NeutralInstr>,
  sig: FuncTypeDef,
  shape: PredicateShape,
  index: number,
  names: Set<string>,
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
  // Forward without keeping the adapter frame. Only propagate a marked
  // source's tail demand to unmarked callers in replaceTailFrames.
  adapter.push({ op: shape.direct && !shape.properTail ? "return_call" : "call", funcIdx: index });
  if (shape.properTail) adapter.push({ op: "return", properTail: true });
  if (result) adapter.push({ op: "call", funcIdx: box });
  const type: FuncTypeDef = {
    kind: "func",
    params: sig.params.map((p, i) => (parameters.has(i) ? bit : p)),
    results: result || truthOnly ? [bit] : sig.results,
  };
  // Projecting a forwarded return may itself reserve types before this entry.
  const body = project(fn.body);
  const name = freeName(names, fn.name + (truthOnly ? "__truth_bits" : "__bits"));
  const entry = (typeIdx: number) => ({ ...fn, name, exported: false, typeIdx, body });
  return { adapter: { ...fn, body: adapter, locals: [] }, type, entry };
}
