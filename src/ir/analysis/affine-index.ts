// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8394) An `i32` value as `constant + Σ factor · term`. Everything is computed modulo 2^32, as `i32` arithmetic is, so
 * the form is exact whether or not the arithmetic wraps.
 */
import type { IrConst, IrInstrUnary, IrValueId } from "../core/nodes.js";
import type { IrDefinitions } from "./value-ranges.js";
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

/** How many definitions a form looks through. An index takes a handful; what lies deeper stays a term. */
const MAX_DEPTH = 100;

type Operation = "+" | "-" | "*";
const WORDS: Readonly<Record<string, Operation>> = { "i32.add": "+", "i32.sub": "-", "i32.mul": "*" };
const NUMBERS: Readonly<Record<string, Operation>> = { "f64.add": "+", "f64.sub": "-", "f64.mul": "*" };
/** Between a word and the same integer as a number. */
export const isConversion = ({ op }: IrInstrUnary): boolean =>
  op === "f64.convert_i32_s" || op === "i32.trunc_sat_f64_s";

/** The integer that a constant is; an f64 only where `seesNumbers`. */
export function integerIn(constant: IrConst, seesNumbers = false): number | undefined {
  if (constant.kind === "i32") return constant.value;
  return seesNumbers && constant.kind === "f64" && Number.isInteger(constant.value) ? constant.value : undefined;
}

/** How the forms of the operands of an `i32.add`, `i32.sub` or `i32.mul` make the form of its result. */
export interface FormArithmetic<Form, Term> {
  readonly constant: (value: number) => Form | undefined;
  readonly term: (term: Term) => Form | undefined;
  /** `base + factor · other`. */
  readonly addScaled: (base: Form, other: Form, factor: number) => Form | undefined;
  /**
   * Also looks into f64 arithmetic on integers, as `trunc(f64(i) * n + f64(j))` has it for `a[i * n + j]`. The form is
   * right where that arithmetic is exact, which the caller has to see to.
   */
  readonly seesNumbers?: true;
  /** `undefined` when the form cannot hold the product, which then is a term of its own. */
  readonly multiply: (lhs: Form, rhs: Form) => Form | undefined;
}

/**
 * Answers the form of a value, or `undefined` when `termOf` knows no term for a value the form would have to name. Each
 * value is looked into once: `p = p + p` over and over would double the work with every step.
 */
export function formsOf<Form, Term>(
  { defs, ssa }: SlotFacts,
  { constant, term, addScaled, multiply, seesNumbers }: FormArithmetic<Form, Term>,
  termOf: (value: IrValueId) => Term | undefined,
): (value: IrValueId) => Form | undefined {
  const forms = new Map<IrValueId, Form | undefined>();
  const asTerm = (value: IrValueId): Form | undefined => {
    const named = termOf(value);
    return named === undefined ? undefined : term(named);
  };
  const lookInto = (value: IrValueId, depth: number): Form | undefined => {
    const def = defs.get(value);
    const known = def?.kind === "const" ? integerIn(def.value, seesNumbers) : undefined;
    if (known !== undefined) return constant(known);
    if (def?.kind === "slot.read") {
      const seen = ssa.reaching.get(value);
      if (seen?.kind === "write") return formOf(seen.write.value, depth + 1);
    }
    if (seesNumbers && def?.kind === "unary" && isConversion(def)) return formOf(def.rand, depth + 1);
    const operation = def?.kind === "binary" ? (WORDS[def.op] ?? (seesNumbers && NUMBERS[def.op])) : undefined;
    if (def?.kind === "binary" && operation) {
      const lhs = formOf(def.lhs, depth + 1);
      const rhs = formOf(def.rhs, depth + 1);
      if (!lhs || !rhs) return undefined;
      const form = operation === "*" ? multiply(lhs, rhs) : addScaled(lhs, rhs, operation === "+" ? 1 : -1);
      return form ?? asTerm(value);
    }
    return asTerm(value);
  };
  const formOf = (value: IrValueId, depth: number): Form | undefined => {
    if (!forms.has(value)) forms.set(value, depth > MAX_DEPTH ? asTerm(value) : lookInto(value, depth));
    return forms.get(value);
  };
  return (value) => formOf(value, 0);
}

const AFFINE: FormArithmetic<Affine, AffineTerm> = {
  constant: (constant) => ({ constant, terms: new Map() }),
  term: (term) => ({ constant: 0, terms: new Map([[term, 1]]) }),
  addScaled,
  multiply: (lhs, rhs) => {
    if (lhs.terms.size === 0) return addScaled(ZERO, rhs, lhs.constant);
    return rhs.terms.size === 0 ? addScaled(ZERO, lhs, rhs.constant) : undefined;
  },
};

export const affineForms = (
  facts: SlotFacts,
  termOf: (value: IrValueId) => AffineTerm | undefined,
): ((value: IrValueId) => Affine | undefined) => formsOf(facts, AFFINE, termOf);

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
