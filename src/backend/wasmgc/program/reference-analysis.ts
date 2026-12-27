// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What `local-reference-facts.ts` knows about a module as a whole, before and while it walks its functions. */
import { SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import type { PackedCode, PackedStorage } from "../../../wasm/physical/packed-code.js";
import { callGraph, type StructWrite } from "./reference-calls.js";
import { type Argument, empty, fact, type Proof, reference, type State, type Value } from "./reference-proofs.js";
import { referenceTypes } from "./reference-types.js";

export type OpName = ReturnType<PackedCode["name"]>;
export type ReferenceAnalysis = ReturnType<typeof referenceAnalysis>;

export function referenceAnalysis(mod: PackedStorage) {
  const { code } = mod;
  const types = referenceTypes(mod.types);
  const { definition, disjoint } = types;
  const globals = mod.globals.map((g, global): Proof | undefined => {
    const floor = reference(g.type)?.initial;
    if (!floor || g.mutable) return floor;
    const producer = g.init.at(-1);
    // These final constructors can only publish a non-null reference. Before
    // publication any trap belongs to module initialization, as before.
    switch (producer?.op) {
      case "record.new":
      case "sequence.new":
      case "sequence.new_fixed":
      case "sequence.new_default":
        return { global, nonNull: true, type: producer.type };
      case "integer.box":
        return { global, nonNull: true, type: SMALL_INTEGER };
      case "function.value":
        return { global, nonNull: true, type: floor.type };
      default:
        return { ...floor, global };
    }
  });
  const signatures = mod.functions.map((fn) => {
    const sig = definition(fn.typeIdx);
    return sig?.kind === "func" ? sig : undefined;
  });
  const canWrite = (state: State, write: StructWrite, owner: Value, slot: number) =>
    slot === write.field && !disjoint(fact(state, owner).type, write.type);
  const graph = callGraph(mod, signatures, types);
  const entries: (Argument[] | undefined)[] = signatures.map((sig) =>
    sig?.params.map((ty) => reference(ty)?.initial ?? empty),
  );
  const results = signatures.map((sig) => (sig?.results.length === 1 ? reference(sig.results[0])?.initial : undefined));
  const exitFloors = results.slice();
  const pending = new Set<number>();
  const writtenIn = new Map<number, readonly number[]>();
  /** The locals that `list` and what is nested in it write. */
  function localsWritten(list: number): readonly number[] {
    let locals = writtenIn.get(list);
    if (!locals) {
      const found = new Set<number>();
      code.walk(list, (row) => {
        const op = code.name(row);
        if (op === "local.set" || op === "local.tee") found.add(code.word(row, 0));
      });
      writtenIn.set(list, (locals = [...found]));
    }
    return locals;
  }
  const contains = (list: number, ops: ReadonlySet<OpName>) => code.some(list, (row) => ops.has(code.name(row)));

  return {
    ...types,
    mod,
    code,
    globals,
    signatures,
    canWrite,
    graph,
    entries,
    results,
    exitFloors,
    pending,
    localsWritten,
    contains,
  };
}
