// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8375 — the specification's functions on mathematical values. They do not call Math.abs, Math.floor or Math.trunc: in
// a program with a read by an unknown key, as every reader of options has one, the Prepared path calls these three as
// values, and its realm cannot.

/** abs. */
export function abs(x: number): number {
  return x < 0 ? -x : x;
}

/** truncate, for a finite number. */
export function truncate(x: number): number {
  return x - (x % 1);
}

/** x modulo y, for a positive y: the result has the sign of y. */
export function modulo(x: number, y: number): number {
  const remainder = x % y;
  return remainder < 0 ? remainder + y : remainder;
}

/** floor, for a finite number. */
export function floor(x: number): number {
  return x - modulo(x, 1);
}
