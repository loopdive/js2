// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What `local-reference-facts.ts` keeps of one function while it walks it. */
import type { ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PackedFunction } from "../../../wasm/physical/packed-code.js";
import type { ReferenceAnalysis } from "./reference-analysis.js";
import type { Site } from "./reference-calls.js";
import type { Operands } from "./reference-operands.js";
import {
  type Argument,
  common,
  empty,
  fact,
  type Field,
  forgetMutable,
  fork,
  nullableReference,
  type Proof,
  reference,
  sameReferenceType,
  type State,
  type Value,
} from "./reference-proofs.js";

/** What stands in rewritten code: a row of the code before, or a new instruction. */
export type Entry = number | NeutralInstr;
/** One walk through one list. `out` is what the list becomes, where the walk emits. */
export interface ListWalk {
  readonly from: number;
  readonly out: Entry[];
  /** The known top of the stack, where the list needs more of it than the last value. */
  readonly operands?: Operands;
  /** Whether a read in `out` can still be made to keep its value. */
  open: boolean;
  /** Whether `out` is not the list. */
  dirty: boolean;
  /** By place in `out`, the local that keeps the value there. */
  tees?: Map<number, number>;
}
type FieldRead = { walk: ListWalk; position: number; type: ValType; local?: number };
const MAX_FIELD_SCRATCH = 16;

export function functionFacts(
  analysis: ReferenceAnalysis,
  fn: PackedFunction,
  id: number,
  sig: FuncTypeDef,
  emit: boolean,
) {
  const { graph, exitFloors, pending, strengthenArgument, localsWritten } = analysis;
  const floor = exitFloors[id];
  const collectResult = !emit && floor !== undefined && !!graph.callers[id]?.size;
  let returned: Proof | undefined;
  function result(value?: Proof) {
    if (!collectResult) return;
    const p = value ?? floor!;
    returned = returned ? common(returned, p) : p;
  }
  const localType = (i: number) => (i < sig.params.length ? sig.params[i] : fn.locals[i - sig.params.length]?.type);
  function local(s: State, i: number): Value | undefined {
    const old = s.locals.get(i);
    if (old) return old;
    const value = reference(localType(i));
    if (value) {
      value.local = i;
      s.locals.set(i, value);
    }
    return value;
  }
  function argumentsAt(site: Site | undefined, operands: readonly (Value | undefined)[], state: State) {
    if (!site || !operands.length) return;
    const params = graph.argumentTypes[site.target]!;
    // Do not seed an incoming call from its target's inferred entry.
    // Fields are read from the current state after evaluating all arguments.
    const proved: Argument[] = site.arguments?.slice() ?? params.map((type) => reference(type)?.initial ?? empty);
    let changed = false;
    const start = params.length - operands.length;
    for (let position = Math.max(0, start); position < params.length; position++) {
      const operand = operands[position - start];
      if (!operand || !reference(params[position])) continue;
      const old = proved[position]!;
      const row = state.fields.get(operand);
      const fields = row && new Map<number, Field<Proof>>();
      if (row && fields)
        for (const [index, cell] of row) fields.set(index, { value: fact(state, cell.value), mutable: cell.mutable });
      const next = strengthenArgument(old, fact(state, operand), fields);
      if (next !== old) {
        proved[position] = next;
        changed = true;
      }
    }
    if (changed) {
      site.arguments = proved;
      pending.add(site.target);
    }
  }
  function weakened(s: State, list: number) {
    const out = fork(s);
    forgetMutable(out);
    for (const index of localsWritten(list)) out.locals.delete(index);
    return out;
  }
  const producers = new WeakMap<Value, FieldRead>();
  const scratch: PackedFunction["locals"] = [];
  function savedField(state: State, value: Value, type: ValType): number | undefined {
    const saved = value.local;
    if (
      saved !== undefined &&
      state.locals.get(saved) === value &&
      sameReferenceType(type, localType(saved)) &&
      (saved < sig.params.length || nullableReference(type))
    )
      return saved;
    const source = producers.get(value);
    if (!source || !sameReferenceType(type, source.type)) return;
    if (source.local !== undefined) return source.local;
    // Only patch a producer whose emission frame is still open. The field
    // token proves the same original access on every reachable incoming path.
    if (!source.walk.open || scratch.length >= MAX_FIELD_SCRATCH) return;
    const index = sig.params.length + fn.locals.length + scratch.length;
    scratch.push({ name: "field_cache", type });
    (source.walk.tees ??= new Map()).set(source.position, index);
    return (source.local = index);
  }

  return {
    analysis,
    emit,
    contents: graph.contents[id]!,
    followed: graph.followed[id]!,
    result,
    localType,
    local,
    argumentsAt,
    weakened,
    producers,
    scratch,
    savedField,
    returned: () => returned,
  };
}
export type FunctionFacts = ReturnType<typeof functionFacts>;
