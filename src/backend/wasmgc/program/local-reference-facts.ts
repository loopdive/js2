// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What a function proves about references on each way through it: that a value is no null, has a type or not, or is what
 * a field holds. Tests whose answer is known and second reads of a field go away.
 *
 * (#10101) It reads and writes the code in columns. No row changes before every function is analysed, and then each
 * function changes only lists of its own.
 */
import type { FuncTypeDef } from "../../../wasm/model/module-records.js";
import type { PackedCode, PackedFunction, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { functionFacts } from "./function-references.js";
import { referenceAnalysis } from "./reference-analysis.js";
import {
  type Argument,
  commonArgument,
  fact,
  type Field,
  hasProof,
  initial,
  newValue,
  reference,
  type Value,
} from "./reference-proofs.js";
import { referenceScanner } from "./reference-walk.js";

/** The functions with lists that no other function has: what holds in one does not hold in another. */
function withOwnLists(code: PackedCode, functions: readonly PackedFunction[]): PackedFunction[] {
  const taken = new Set<number>();
  return functions.map((fn) => {
    const lists = code.innerFirst(fn.list);
    for (const list of lists) if (taken.has(list)) return { ...fn, list: code.copyOf(fn.list) };
    for (const list of lists) taken.add(list);
    return fn;
  });
}

export function carryLocalReferenceFacts<M extends PackedStorage>(mod: M): M {
  if (mod.imports.length) return mod;
  const functions = withOwnLists(mod.code, mod.functions);
  const analysis = referenceAnalysis({ ...mod, functions });
  const { signatures, graph, entries, results, exitFloors, pending, strengthen, strengthenArgument } = analysis;
  function run(fn: PackedFunction, id: number, sig: FuncTypeDef, emit: boolean): PackedFunction {
    if (emit && !graph.contents[id]!.optimize) return fn;
    const ctx = functionFacts(analysis, fn, id, sig, emit);
    const { result, scratch } = ctx;
    const scan = referenceScanner(ctx);
    const state = initial();
    for (const [i, proof] of entries[id]!.entries())
      if (hasProof(proof) || proof.fields) {
        const owner = newValue(proof);
        owner.local = i;
        state.locals.set(i, owner);
        if (proof.fields) {
          const row = new Map<number, Field<Value>>();
          for (const [index, cell] of proof.fields)
            row.set(index, { value: newValue(cell.value), mutable: cell.mutable });
          state.fields.set(owner, row);
        }
      }
    const next = scan(fn.list, state);
    if (next.state) result(next.last && fact(next.state, next.last));

    const returned = ctx.returned();
    if (returned) {
      const old = results[id]!;
      const proof = strengthen(old, returned);
      if (proof !== old) {
        results[id] = proof;
        for (const caller of graph.callers[id]!) pending.add(caller);
      }
    }
    return scratch.length ? { ...fn, locals: [...fn.locals, ...scratch] } : fn;
  }

  // Starting from declared types makes every improvement independently
  // valid. Cycles can carry a proof already established on all entries,
  // but cannot manufacture it. A budget stops propagation, not validity.
  const rounds = new Uint8Array(mod.functions.length);
  const useful = (id: number) =>
    graph.followed[id]!.sites.size > 0 || (exitFloors[id] !== undefined && graph.callers[id]!.size > 0);
  for (const [id] of mod.functions.entries()) if (useful(id)) pending.add(id);
  while (pending.size) {
    const id = pending.values().next().value!;
    pending.delete(id);
    const sig = signatures[id];
    if (!sig || rounds[id]! >= 4) continue;
    rounds[id]!++;
    const incoming = graph.incoming[id]!;
    const parameters = graph.argumentTypes[id];
    if (incoming.length && parameters) {
      const row = entries[id]!;
      for (const [i, type] of parameters.entries()) {
        const floor = reference(type)?.initial;
        if (!floor) continue;
        let merged: Argument = incoming[0]!.arguments?.[i] ?? floor;
        for (let j = 1; j < incoming.length; j++) merged = commonArgument(merged, incoming[j]!.arguments?.[i] ?? floor);
        row[i] = strengthenArgument(row[i]!, merged, merged.fields);
      }
    }
    if (useful(id)) run(functions[id]!, id, sig, false);
  }
  const complete = functions.map((fn, id) => {
    const sig = signatures[id];
    return sig ? run(fn, id, sig, true) : fn;
  });
  return { ...mod, functions: complete };
}
