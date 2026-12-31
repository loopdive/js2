// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8394) An `i32` value as `constant + Σ factor · term`. Everything is computed modulo 2^32, as `i32` arithmetic is, so
 * the form is exact whether or not the arithmetic wraps.
 */
import type { IrValueId } from "../core/nodes.js";
import type { LoopPassesFacts } from "./loop-passes.js";
import type { IrDefinitions } from "./value-ranges.js";
import type { SlotDef, SlotSsa } from "./slot-ssa.js";

/** (#10685) A product of two terms: `y * w` is one term for all reads of `y` that see the same. */
interface ProductTerm {
  readonly kind: "product";
}

/** What the form does not look into: a value, or the one value every read of a slot sees that a merge reaches. */
export type AffineTerm = IrValueId | SlotDef | ProductTerm;

export interface Affine {
  readonly constant: number;
  /** No factor is zero. */
  readonly terms: ReadonlyMap<AffineTerm, number>;
}

export interface SlotFacts {
  readonly defs: IrDefinitions;
  readonly ssa: SlotSsa;
  readonly passes?: LoopPassesFacts;
}

/** How many definitions a form looks through. An index takes a handful; what lies deeper stays a term. */
const MAX_DEPTH = 100;

/** A product of two sums has as many terms as their product. */
const MAX_PRODUCTS = 8;

/**
 * Answers the form of a value, or `undefined` when `termOf` knows no term for a value the form would have to name. Each
 * value is looked into once: `p = p + p` over and over would double the work with every step. Terms are only multiplied
 * where both are `isSteady`: who asks for the factor of a counter has to find it.
 */
export function affineForms(
  { defs, ssa }: SlotFacts,
  termOf: (value: IrValueId) => AffineTerm | undefined,
  isSteady: (term: AffineTerm) => boolean,
): (value: IrValueId) => Affine | undefined {
  const forms = new Map<IrValueId, Affine | undefined>();
  const products = new Map<AffineTerm, Map<AffineTerm, ProductTerm>>();
  const productOf = (one: AffineTerm, other: AffineTerm): ProductTerm => {
    const known = products.get(one)?.get(other) ?? products.get(other)?.get(one);
    if (known) return known;
    const product: ProductTerm = { kind: "product" };
    products.set(one, (products.get(one) ?? new Map()).set(other, product));
    return product;
  };
  const multiplied = (lhs: Affine, rhs: Affine): Affine | undefined => {
    const [ours, theirs] = [[...lhs.terms], [...rhs.terms]];
    if (ours.length * theirs.length > MAX_PRODUCTS) return undefined;
    if (![...lhs.terms.keys(), ...rhs.terms.keys()].every(isSteady)) return undefined;
    let sum = addScaled(addScaled(ZERO, rhs, lhs.constant), { ...lhs, constant: 0 }, rhs.constant);
    for (const [one, count] of ours)
      for (const [other, factor] of theirs) {
        const terms = new Map([[productOf(one, other), Math.imul(count, factor)]]);
        sum = addScaled(sum, { constant: 0, terms }, 1);
      }
    return sum;
  };
  const asTerm = (value: IrValueId): Affine | undefined => {
    const term = termOf(value);
    return term === undefined ? undefined : { constant: 0, terms: new Map([[term, 1]]) };
  };
  const lookInto = (value: IrValueId, depth: number): Affine | undefined => {
    const def = defs.get(value);
    if (def?.kind === "const" && def.value.kind === "i32") return { constant: def.value.value, terms: new Map() };
    if (def?.kind === "slot.read") {
      const seen = ssa.reaching.get(value);
      if (seen?.kind === "write") return formOf(seen.write.value, depth + 1);
    }
    if (def?.kind === "binary" && (def.op === "i32.add" || def.op === "i32.sub" || def.op === "i32.mul")) {
      const lhs = formOf(def.lhs, depth + 1);
      const rhs = formOf(def.rhs, depth + 1);
      if (!lhs || !rhs) return undefined;
      if (def.op !== "i32.mul") return addScaled(lhs, rhs, def.op === "i32.add" ? 1 : -1);
      if (lhs.terms.size === 0) return addScaled(ZERO, rhs, lhs.constant);
      if (rhs.terms.size === 0) return addScaled(ZERO, lhs, rhs.constant);
      const product = multiplied(lhs, rhs);
      if (product) return product;
    }
    return asTerm(value);
  };
  const formOf = (value: IrValueId, depth: number): Affine | undefined => {
    if (!forms.has(value)) forms.set(value, depth > MAX_DEPTH ? asTerm(value) : lookInto(value, depth));
    return forms.get(value);
  };
  return (value) => formOf(value, 0);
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
