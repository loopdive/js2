// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Short literals pass their elements as parameters. Bound the number of runtime bodies per realm. */
export const ARRAY_LITERALS = [
  "js.object.create-array-1",
  "js.object.create-array-2",
  "js.object.create-array-3",
  "js.object.create-array-4",
] as const;
export const ARRAY_CREATIONS: ReadonlySet<string> = new Set(["js.object.create-array", ...ARRAY_LITERALS]);
export type ArrayLiteralContract = (typeof ARRAY_LITERALS)[number];

export function perArrayLiteral<T>(build: (contract: ArrayLiteralContract, length: number) => T) {
  return Object.fromEntries(ARRAY_LITERALS.map((name, i) => [name, build(name, i + 1)])) as Record<
    ArrayLiteralContract,
    T
  >;
}
