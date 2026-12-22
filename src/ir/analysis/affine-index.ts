// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8394) An `i32` value as `constant + Σ factor · term`. Everything is computed modulo 2^32, as `i32` arithmetic is, so
 * the form is exact whether or not the arithmetic wraps.
 */
import type { IrValueId } from "../core/nodes.js";
import type { IrDefinitions } from "./induction.js";
import type { SlotDef, SlotSsa } from "./slot-ssa.js";

/** What the form does not look into: a value, or the one value every read of a slot sees that a merge reaches. */
export type AffineTerm = IrValueId | SlotDef;

export interface Affine {
  readonly constant: number;
  /** No factor is zero. */
  readonly terms: ReadonlyMap<AffineTerm, number>;
}

export interface SlotFacts {
  readonly defs: IrDefinitions;
  readonly ssa: SlotSsa;
}

/** The form of `value`, or `undefined` when `termOf` knows no term for a value the form would have to name. */
export function affineOf(
  value: IrValueId,
  facts: SlotFacts,
  termOf: (value: IrValueId) => AffineTerm | undefined,
): Affine | undefined {
  const formOf = (operand: IrValueId): Affine | undefined => affineOf(operand, facts, termOf);
  const def = facts.defs.get(value);
  if (def?.kind === "const" && def.value.kind === "i32") return { constant: def.value.value, terms: new Map() };
  if (def?.kind === "slot.read") {
    const seen = facts.ssa.reaching.get(value);
    if (seen?.kind === "write") return formOf(seen.write.value);
  }
  if (def?.kind === "binary" && (def.op === "i32.add" || def.op === "i32.sub" || def.op === "i32.mul")) {
    const lhs = formOf(def.lhs);
    const rhs = formOf(def.rhs);
    if (!lhs || !rhs) return undefined;
    if (def.op !== "i32.mul") return addScaled(lhs, rhs, def.op === "i32.add" ? 1 : -1);
    if (lhs.terms.size === 0) return addScaled(ZERO, rhs, lhs.constant);
    if (rhs.terms.size === 0) return addScaled(ZERO, lhs, rhs.constant);
  }
  const term = termOf(value);
  return term === undefined ? undefined : { constant: 0, terms: new Map([[term, 1]]) };
}

const ZERO: Affine = { constant: 0, terms: new Map() };

/** `base + factor · other`. */
export function addScaled(base: Affine, other: Affine, factor: number): Affine {
  const terms = new Map(base.terms);
  for (const [term, count] of other.terms) {
    const sum = ((terms.get(term) ?? 0) + Math.imul(count, factor)) | 0;
    if (sum === 0) terms.delete(term);
    else terms.set(term, sum);
  }
  return { constant: (base.constant + Math.imul(other.constant, factor)) | 0, terms };
}
