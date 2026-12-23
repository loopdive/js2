// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Escape analysis for stack allocation (#747, Phase 1).
//
// Built directly on the #1587 ownership/access analysis: that pass already
// decides *whether* an allocation escapes (ownership `escaped` / access
// `escape`); this consumer decides *how* it escapes so downstream
// optimizations (scalar replacement, stack allocation, #652 compile-time ARC)
// can act on the classification.
//
// Classification (ECMA-agnostic; see the issue #747 "What escape means"):
//   - `local`    — never escapes; lifetime bounded by the function. Candidate
//                  for scalar replacement / stack allocation.
//   - `returned` — flows to a `return` terminator (or `async.return`).
//   - `stored`   — written into a heap-reachable field of another object/array
//                  (object.set / class.set / refcell.set newValue).
//   - `captured` — closed over by a `closure.new` capture list.
//   - `opaque`   — passed to an opaque call / extern / coercion / await / throw;
//                  the callee may retain it. The most conservative escape.
//
// Like #1587 this pass is *inference*, default-OFF, and inert: it writes to the
// `AllocSiteRegistry` `escape` namespace (reserved by ADR-0013 for this issue)
// and NEVER mutates the IR. Removing it cannot change emitted Wasm. Scalar
// replacement / stack allocation itself is a follow-up that consumes this
// classification; Phase 1 only produces it (matching #1587's "annotation-only
// demonstration consumer" discipline).

import type { AllocSiteRegistry } from "./alloc-registry.js";
import { ALLOC_NAMESPACES } from "./alloc-registry.js";
import { allocationEvidenceRule } from "./allocation-evidence/effect-rules.js";
import { forEachInstrDeep, type IrFunction, type IrInstr, type IrTerminator, type IrValueId } from "../core/nodes.js";
import { operandUses } from "./operand-fates.js";
import { analyzeOwnership, collectAllocs, type OwnershipResult } from "./ownership.js";

/**
 * How an allocation escapes its defining function. Ordered most-precise →
 * most-conservative; `local` is the only stack-allocatable classification.
 */
export type EscapeClass = "local" | "returned" | "stored" | "captured" | "opaque";

export interface EscapeInfo {
  readonly classification: EscapeClass;
  /** True iff `classification === "local"` — safe for scalar replacement. */
  readonly stackAllocatable: boolean;
}

/** Severity order — a value flowing through several escape edges takes the max. */
const ESCAPE_RANK: Readonly<Record<EscapeClass, number>> = {
  local: 0,
  returned: 1,
  stored: 2,
  captured: 3,
  opaque: 4,
};

function worse(a: EscapeClass, b: EscapeClass): EscapeClass {
  return ESCAPE_RANK[a] >= ESCAPE_RANK[b] ? a : b;
}

/** Per-function escape-analysis result, keyed by allocation result value. */
export class EscapeResult {
  constructor(private readonly infos: ReadonlyMap<IrValueId, EscapeInfo>) {}

  /** Escape info for an allocation value, or `undefined` if it is not an alloc. */
  of(value: IrValueId): EscapeInfo | undefined {
    return this.infos.get(value);
  }

  classOf(value: IrValueId): EscapeClass | undefined {
    return this.infos.get(value)?.classification;
  }

  /** Allocation values proven `local` — the stack-allocation candidates. */
  localAllocations(): IrValueId[] {
    const out: IrValueId[] = [];
    for (const [v, info] of this.infos) {
      if (info.classification === "local") out.push(v);
    }
    return out;
  }

  entries(): Iterable<[IrValueId, EscapeInfo]> {
    return this.infos.entries();
  }
}

/**
 * Run escape analysis on `fn`. Uses the #1587 ownership result (computed fresh
 * when not supplied) as the escape oracle, then walks the IR to attribute the
 * strongest escape edge per allocation. When `registry` is supplied, each
 * allocation's classification is written under the `escape` namespace keyed by
 * the defining instr's alloc id.
 */
export function analyzeEscape(
  fn: IrFunction,
  registry?: AllocSiteRegistry,
  precomputedOwnership?: OwnershipResult,
): EscapeResult {
  const ownership = precomputedOwnership ?? analyzeOwnership(fn, registry);

  // value -> (allocId, defining instr kind) for every allocation site.
  const allocs = new Map<IrValueId, number>();
  collectAllocs(fn, allocs);

  // Seed every allocation as `local`; escape edges only ever raise the class.
  const cls = new Map<IrValueId, EscapeClass>();
  for (const v of allocs.keys()) cls.set(v, "local");

  const raise = (v: IrValueId, c: EscapeClass): void => {
    if (!cls.has(v)) return; // only classify known allocations
    cls.set(v, worse(cls.get(v)!, c));
  };

  // Attribute escape edges by walking every instr + terminator.
  const visitInstr = (instr: IrInstr): void => {
    switch (instr.kind) {
      case "vec.get":
      case "vec.len":
      case "vec.set": {
        const rule = allocationEvidenceRule(instr);
        if (rule.kind !== "effects" || rule.directEscape.length !== 0)
          throw new Error("allocation rule mismatch: vector direct escape");
        break;
      }
      default:
        for (const { value, fate } of operandUses(instr)) {
          if (fate === "stored" || fate === "captured" || fate === "returned" || fate === "opaque") raise(value, fate);
        }
    }
  };

  const visitTerminator = (term: IrTerminator): void => {
    if (term.kind === "return") {
      for (const v of term.values) raise(v, "returned");
    }
  };

  for (const block of fn.blocks) {
    for (const instr of block.instrs) forEachInstrDeep(instr, visitInstr);
    visitTerminator(block.terminator);
  }

  // Soundness backstop: if #1587 proved a value escaped but our edge walk found
  // no specific edge (e.g. an escape path the edge attribution doesn't model),
  // never report it as `local`. Fall back to `opaque` — the safe default.
  for (const v of allocs.keys()) {
    const c = cls.get(v)!;
    if (c === "local" && !ownership.isStackAllocatable(v)) {
      cls.set(v, "opaque");
    }
  }

  const infos = new Map<IrValueId, EscapeInfo>();
  for (const [v, allocId] of allocs) {
    const classification = cls.get(v)!;
    const info: EscapeInfo = { classification, stackAllocatable: classification === "local" };
    infos.set(v, info);
    if (registry) {
      registry.annotate(allocId as never, ALLOC_NAMESPACES.escape, {
        classification,
        stackAllocatable: info.stackAllocatable,
      });
    }
  }

  return new EscapeResult(infos);
}
