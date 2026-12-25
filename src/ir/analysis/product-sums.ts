// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8599) An `i32` value as `Σ factor · a · b · …`, modulo 2^32 as `i32` arithmetic is. The address of `x[i * n + j]` in
 * a program with pointers has this form, where `affine-index.ts` ends at the first product of two variables.
 */
import type { IrValueId } from "../core/nodes.js";
import type { FormArithmetic } from "./affine-index.js";

interface Product {
  /** Not zero. */
  readonly factor: number;
  /** In ascending order; none for a constant. */
  readonly values: readonly IrValueId[];
}

/** Each product is filed under what it multiplies. */
export type ProductSum = ReadonlyMap<string, Product>;

/** An address takes a handful. What multiplies out to more stays a value of its own. */
const MAX_PRODUCTS = 32;

function sumOf(products: Iterable<Product>): ProductSum {
  const sum = new Map<string, Product>();
  for (const { factor, values } of products) {
    const key = values.join("*");
    const total = ((sum.get(key)?.factor ?? 0) + factor) | 0;
    if (total === 0) sum.delete(key);
    else sum.set(key, { factor: total, values });
  }
  return sum;
}

export const constantSum = (factor: number): ProductSum =>
  sumOf([{ factor, values: [] }]);

export function addScaledSum(
  base: ProductSum,
  other: ProductSum,
  scale: number,
): ProductSum {
  const scaled = [...other.values()].map(({ factor, values }) => ({
    factor: Math.imul(factor, scale),
    values,
  }));
  return sumOf([...base.values(), ...scaled]);
}

function multiplySums(
  lhs: ProductSum,
  rhs: ProductSum,
): ProductSum | undefined {
  if (lhs.size * rhs.size > MAX_PRODUCTS) return undefined;
  return sumOf(
    [...lhs.values()].flatMap((a) =>
      [...rhs.values()].map((b) => ({
        factor: Math.imul(a.factor, b.factor),
        values: [...a.values, ...b.values].sort((one, other) => one - other),
      })),
    ),
  );
}

export const PRODUCT_SUMS: FormArithmetic<ProductSum, IrValueId> = {
  constant: constantSum,
  term: (value) => sumOf([{ factor: 1, values: [value] }]),
  addScaled: addScaledSum,
  multiply: multiplySums,
};

/** `sum` as `slope · value + rest`; undefined where it has a power of the value. */
export function splitBy(
  sum: ProductSum,
  value: IrValueId,
): { slope: ProductSum; rest: ProductSum } | undefined {
  const [withValue, without]: [Product[], Product[]] = [[], []];
  for (const product of sum.values())
    (product.values.includes(value) ? withValue : without).push(product);
  const slope = withValue.map(({ factor, values }) => ({
    factor,
    values: values.filter((other) => other !== value),
  }));
  if (
    slope.some(
      ({ values }, index) =>
        values.length + 1 < withValue[index]!.values.length,
    )
  )
    return undefined;
  return { slope: sumOf(slope), rest: sumOf(without) };
}

/** The same text for equal sums. */
export const keyOf = (sum: ProductSum): string =>
  [...sum]
    .map(([key, { factor }]) => `${factor}*${key}`)
    .sort()
    .join("+");
