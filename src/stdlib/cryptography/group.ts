// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the elliptic curves share. */
import type { Modulus, Residue } from "./modulus.js";

export interface Group<Point> {
  readonly zero: Point;
  /** How many points it has, a prime. */
  readonly order: bigint;
  add(first: Point, second: Point): Point;
}

/** `point` added to itself `scalar` times: four bits at a time, the same steps whatever the bits are. */
export function times<Point>(group: Group<Point>, point: Point, scalar: bigint): Point {
  const multiples = [group.zero, point];
  for (let index = 2; index < 16; index++) multiples.push(group.add(multiples[index - 1]!, point));
  let sum = group.zero;
  for (const digit of scalar.toString(16).padStart(group.order.toString(16).length, "0")) {
    for (let step = 0; step < 4; step++) sum = group.add(sum, sum);
    sum = group.add(sum, multiples[parseInt(digit, 16)]!);
  }
  return sum;
}

/** The number whose square is `square`, or undefined where there is none, after Tonelli and Shanks. */
export function squareRoot(field: Modulus, square: Residue): Residue | undefined {
  if (field.isZero(square)) return square;
  const most = field.number - 1n;
  let [odd, twos] = [most, 0];
  for (; odd % 2n === 0n; twos++) odd /= 2n;
  let other = 2n;
  const isSquare = (number: bigint) => field.equals(field.power(field.from(number), most / 2n), field.one);
  while (isSquare(other)) other++;
  let step = field.power(field.from(other), odd);
  let rest = field.power(square, odd);
  let root = field.power(square, (odd + 1n) / 2n);
  while (!field.equals(rest, field.one)) {
    let depth = 0;
    for (let power = rest; !field.equals(power, field.one); depth++) power = field.multiply(power, power);
    if (depth === twos) return undefined;
    for (let count = twos - depth - 1; count > 0; count--) step = field.multiply(step, step);
    root = field.multiply(root, step);
    step = field.multiply(step, step);
    rest = field.multiply(rest, step);
    twos = depth;
  }
  return root;
}
