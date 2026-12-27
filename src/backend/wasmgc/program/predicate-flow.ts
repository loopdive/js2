// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { replaceChildren, walkChildren, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { InvocationContextSlots, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { directCallMatcher, physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";

const CALLS = seek(["call"]);

type Helpers = NonNullable<InvocationContextSlots["booleanDemand"]>;
const bit = { kind: "i32" } as const;

/** Expose direct Boolean demand before selecting guarded entry variants.
 * A miss still checks the actual dispatcher result, which may be any JS value. */
export function predicateFlow(
  mod: PhysicalModuleStorage<NeutralInstr>,
  helpers: Helpers,
  predicate: (op: NeutralInstr) => boolean,
) {
  const calls = directCallMatcher(mod);
  const check = physicalFunctionIndex(mod, helpers.check);
  const box = physicalFunctionIndex(mod, helpers.box);

  return (fn: WasmFunction<NeutralInstr>, arity: number): WasmFunction<NeutralInstr> => {
    if (!rowsOf(fn.body, CALLS).some((row) => predicate(siteAt(row).op))) return fn;

    // Local storage is private. A set/get is disposable only if *every*
    // read has its own adjacent write, including loop and exceptional exits.
    const exposed = new Set<number>();
    const invalid = new Set<number>();
    const tested = new Set<number>();
    const sources = new Map<number, NeutralInstr[]>();
    // Allocate one destination for each physical list. Iterating a Map
    // also visits the newly discovered arms without using the JS stack.
    const lists = new Map<NeutralInstr[], NeutralInstr[]>([[fn.body, []]]);
    const parents = new Map<NeutralInstr[], NeutralInstr[][]>();
    const transfers = new Set<NeutralInstr[]>();
    for (const ops of lists.keys()) {
      for (const [j, op] of ops.entries()) {
        if (op.op === "local.get") {
          const prev = ops[j - 1];
          if (prev?.op !== "local.set" || prev.index !== op.index) exposed.add(op.index);
          if (calls(ops[j + 1], check)) tested.add(op.index);
          else invalid.add(op.index);
        } else if (op.op === "local.tee") invalid.add(op.index);
        else if (op.op === "local.set" && j > 0) {
          const values = sources.get(op.index) ?? [];
          values.push(ops[j - 1]!);
          sources.set(op.index, values);
        }
        if ("depth" in op || op.op === "br_table" || op.op === "try_table") transfers.add(ops);
        walkChildren(op, (child) => {
          const edges = parents.get(child) ?? [];
          edges.push(ops);
          parents.set(child, edges);
          if (!lists.has(child)) lists.set(child, []);
        });
      }
    }

    // A transfer in a shared arm affects every enclosing join. Propagate
    // once per edge instead of rescanning each nested candidate.
    for (const child of transfers) {
      for (const parent of parents.get(child) ?? []) transfers.add(parent);
    }

    function spill(ops: NeutralInstr[], at: number) {
      const set = ops[at],
        get = ops[at + 1];
      return set?.op === "local.set" && get?.op === "local.get" && set.index === get.index && !exposed.has(set.index);
    }
    const endsInPredicate = (ops: NeutralInstr[]) => {
      const last = ops.at(spill(ops, ops.length - 2) ? -3 : -1);
      return !!last && predicate(last);
    };
    // Only fallthrough may carry the result of a retyped conditional.
    // Reject even inner branches conservatively, including table handlers.
    function join(op?: NeutralInstr): op is Extract<NeutralInstr, { op: "if" }> {
      if (
        op?.op !== "if" ||
        op.blockType.kind !== "val" ||
        op.blockType.type.kind !== "anyref" ||
        !op.else ||
        !(endsInPredicate(op.then) || endsInPredicate(op.else))
      )
        return false;
      return !transfers.has(op.then) && !transfers.has(op.else);
    }

    // Only the native, total ToBoolean moves. Its null arm returns zero,
    // so the default i32 also covers paths before the first local.set.
    // Recheck every assignment, including unrelated loop-carried writes.
    const bits = new Set<number>();
    for (const index of tested) {
      if (invalid.has(index) || fn.locals[index - arity]?.type.kind !== "anyref") continue;
      if (sources.get(index)?.some((op) => predicate(op) || join(op) || calls(op, box))) bits.add(index);
    }
    const checkUse: NeutralInstr = { op: "call", funcIdx: helpers.check };
    const demanded = new Map<NeutralInstr[], NeutralInstr[]>();
    function demand(out: NeutralInstr[]) {
      if (calls(out.at(-1), box)) {
        out.pop();
        out.push({ op: "i32.eqz" }, { op: "i32.eqz" });
      } else out.push(checkUse);
    }
    function arm(source: NeutralInstr[]) {
      const result = demanded.get(source) ?? [];
      demanded.set(source, result);
      return result;
    }
    const original = (child: NeutralInstr[]) => lists.get(child)!;
    for (const [ops, out] of lists) {
      for (let j = 0; j < ops.length; j++) {
        const op = ops[j]!;
        if (op.op === "local.get" && bits.has(op.index)) {
          out.push(op);
          j++;
        } else if (op.op === "local.set" && bits.has(op.index)) {
          const prev = ops[j - 1];
          if (join(prev)) {
            out.pop();
            out.push({ ...prev, blockType: { kind: "val", type: bit }, then: arm(prev.then), else: arm(prev.else!) });
          } else demand(out);
          out.push(op);
        } else if (op.op === "local.set" && spill(ops, j) && j > 0 && predicate(ops[j - 1]!)) {
          j++;
        } else if (calls(op, check) && calls(out.at(-1), box)) demand(out);
        else out.push(replaceChildren(op, original)); // `original` may still be empty
      }
    }
    // A shared arm may feed both a value and a condition. Finish its
    // conditional copy only once the shared value body has been rewritten.
    for (const [ops, out] of demanded) {
      for (const op of original(ops)) out.push(op);
      demand(out);
    }
    return {
      ...fn,
      locals: fn.locals.map((local, i) => (bits.has(i + arity) ? { ...local, type: bit } : local)),
      body: original(fn.body),
    };
  };
}
