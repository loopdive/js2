// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9566) Sums of products of whole numbers whose values only the running program knows: `4·y·w + 4·x + 3`. Unlike the
 * forms of `affine-index.ts`, which are exact modulo 2^32, these say how large a number is.
 */

/** The factor of each product. A product is named by its atoms in ascending order; the empty one is the constant. */
export type Polynomial = ReadonlyMap<string, number>;

export const constantPolynomial = (value: number): Polynomial => new Map(value === 0 ? [] : [["", value]]);
export const atomPolynomial = (atom: number): Polynomial => new Map([[`${atom}`, 1]]);

/** The atoms of a product. */
export const atomsOf = (product: string): readonly number[] => (product === "" ? [] : product.split(",").map(Number));

/** `base + factor · other`. */
export function addPolynomials(base: Polynomial, other: Polynomial, factor = 1): Polynomial {
  const sum = new Map(base);
  for (const [product, count] of other) {
    const total = (sum.get(product) ?? 0) + factor * count;
    if (total === 0) sum.delete(product);
    else sum.set(product, total);
  }
  return sum;
}

export function multiplyPolynomials(left: Polynomial, right: Polynomial): Polynomial {
  let sum: Polynomial = new Map();
  for (const [product, factor] of left) {
    const atoms = atomsOf(product);
    const row = new Map<string, number>();
    for (const [other, count] of right)
      row.set([...atoms, ...atomsOf(other)].sort((a, b) => a - b).join(), factor * count);
    sum = addPolynomials(sum, row);
  }
  return sum;
}

/** `polynomial` with `replacement` in the place of `atom`, by the sign of the product that holds it. */
export function substitute(
  polynomial: Polynomial,
  atom: number,
  replacement: (isPositive: boolean) => Polynomial,
): Polynomial {
  let sum: Polynomial = new Map();
  for (const [product, factor] of polynomial) {
    let term: Polynomial = constantPolynomial(factor);
    for (const part of atomsOf(product))
      term = multiplyPolynomials(term, part === atom ? replacement(factor > 0) : atomPolynomial(part));
    sum = addPolynomials(sum, term);
  }
  return sum;
}

/** The value, when it does not depend on the running program. */
export function constantOf(polynomial: Polynomial): number | undefined {
  if (polynomial.size === 0) return 0;
  return polynomial.size === 1 ? polynomial.get("") : undefined;
}
