// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) An integer as `Σ factor · a · b · …`. The address of `x[i * n + j]` in
 * a program with pointers has this form, where `affine-index.ts` ends at the first product of two variables.
 */
import type { IrValueId } from "../core/nodes.js";
import type { FormArithmetic } from "./affine-index.js";

interface Product {
  /** Not zero, but in {@link MAGNITUDES}. */
  readonly factor: number;
  /** In ascending order; none for a constant. */
  readonly values: readonly IrValueId[];
}

/** Each product is filed under what it multiplies. */
export type ProductSum = ReadonlyMap<string, Product>;

/** An address takes a handful. What multiplies out to more stays a value of its own. */
const MAX_PRODUCTS = 32;

/** How factors multiply and add up, and which of them fit; undefined where a sum has none for the result. */
interface FactorArithmetic {
  readonly times: (lhs: number, rhs: number) => number;
  readonly fit: (total: number) => number | undefined;
  /** Whether zero stays: a product with it is NaN where the other value has no end. */
  readonly keepsZeros?: true;
}

const WORD_FACTORS: FactorArithmetic = { times: Math.imul, fit: (total) => total | 0 };
const EXACT_FACTORS: FactorArithmetic = {
  times: (lhs, rhs) => lhs * rhs,
  fit: (total) => (Math.abs(total) < 2 ** 31 ? total : undefined),
};

function sumOf(products: Iterable<Product>, { fit, keepsZeros }: FactorArithmetic): ProductSum | undefined {
  const sum = new Map<string, Product>();
  for (const { factor, values } of products) {
    const key = values.join("*");
    const total = fit((sum.get(key)?.factor ?? 0) + factor);
    if (total === undefined) return undefined;
    if (total === 0 && !keepsZeros) sum.delete(key);
    else sum.set(key, { factor: total, values });
  }
  return sum;
}

function sumsWith(factors: FactorArithmetic): FormArithmetic<ProductSum, IrValueId> {
  const { times } = factors;
  return {
    constant: (factor) => sumOf([{ factor, values: [] }], factors),
    term: (value) => sumOf([{ factor: 1, values: [value] }], factors),
    addScaled: (base, other, scale) =>
      sumOf(
        [...base.values(), ...[...other.values()].map((row) => ({ ...row, factor: times(row.factor, scale) }))],
        factors,
      ),
    multiply: (lhs, rhs) => {
      if (lhs.size * rhs.size > MAX_PRODUCTS) return undefined;
      const products = [...lhs.values()].flatMap((a) =>
        [...rhs.values()].map((b) => ({
          factor: times(a.factor, b.factor),
          values: [...a.values, ...b.values].sort((one, other) => one - other),
        })),
      );
      return sumOf(products, factors);
    },
  };
}

/** Of i32 arithmetic, modulo 2^32. */
export const WORD_SUMS = sumsWith(WORD_FACTORS);
const EXACT_SUMS = sumsWith(EXACT_FACTORS);
const MAGNITUDE_SUMS = sumsWith({ ...EXACT_FACTORS, keepsZeros: true });
/** Of i32 and f64 arithmetic on integers, right where the magnitude stays below 2^31. */
export const NUMBER_SUMS: FormArithmetic<ProductSum, IrValueId> = { ...EXACT_SUMS, seesNumbers: true };
/**
 * What no result on the way to a value exceeds, where no variable is negative: the sum with every product added. A
 * larger one on the way can only have been multiplied by zero, whose product stays and names its variables.
 */
export const MAGNITUDES: FormArithmetic<ProductSum, IrValueId> = {
  ...MAGNITUDE_SUMS,
  seesNumbers: true,
  constant: (value) => MAGNITUDE_SUMS.constant(Math.abs(value)),
  addScaled: (base, other, scale) => MAGNITUDE_SUMS.addScaled(base, other, Math.abs(scale)),
};

/** `sum + offset`. */
export const addOffset = (sum: ProductSum, offset: number): ProductSum =>
  WORD_SUMS.addScaled(sum, WORD_SUMS.constant(offset)!, 1)!;

/** `sum` as `slope · value + rest`; undefined where it has a power of the value. */
export function splitBy(sum: ProductSum, value: IrValueId): { slope: ProductSum; rest: ProductSum } | undefined {
  const [withValue, without]: [Product[], Product[]] = [[], []];
  for (const product of sum.values()) (product.values.includes(value) ? withValue : without).push(product);
  const slope = withValue.map(({ factor, values }) => ({
    factor,
    values: values.filter((other) => other !== value),
  }));
  if (slope.some(({ values }, index) => values.length + 1 < withValue[index]!.values.length)) return undefined;
  return { slope: sumOf(slope, WORD_FACTORS)!, rest: sumOf(without, WORD_FACTORS)! };
}

/** The number that a sum without variables is. */
export function constantIn(sum: ProductSum): number | undefined {
  const [first, ...others] = sum.values();
  if (!first) return 0;
  return first.values.length === 0 && others.length === 0 ? first.factor : undefined;
}

/** The same text for equal sums. */
export const keyOf = (sum: ProductSum): string =>
  [...sum]
    .map(([key, { factor }]) => `${factor}*${key}`)
    .sort()
    .join("+");
