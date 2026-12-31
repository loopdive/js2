// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Signatures with elliptic curves: ECDSA (FIPS 186-5). */
import { times } from "./group.js";
import { numberOfBytes } from "./number-bytes.js";
import type { Curve } from "./weierstrass.js";

type Point = Curve["base"];

/** A number from 1 to below `limit`, of random bytes that `fill` answers. */
export function drawBelow(limit: bigint, fill: (bytes: Uint8Array) => Uint8Array): bigint {
  const bits = limit.toString(2).length;
  const bytes = new Uint8Array(Math.ceil(bits / 8));
  for (;;) {
    const number = numberOfBytes(fill(bytes)) >> BigInt(8 * bytes.length - bits);
    if (number > 0n && number < limit) return number;
  }
}

/** The first bits of `hash`, as many as the order has. */
function scalarOf(curve: Curve, hash: Uint8Array): bigint {
  const surplus = 8 * hash.length - curve.order.toString(2).length;
  return surplus > 0 ? numberOfBytes(hash) >> BigInt(surplus) : numberOfBytes(hash);
}

/** `draw` answers a new secret number for each try. */
export function signHash(curve: Curve, secret: bigint, hash: Uint8Array, draw: () => bigint): [bigint, bigint] {
  const { scalars } = curve;
  const message = scalars.from(scalarOf(curve, hash));
  for (;;) {
    const once = draw();
    const first = curve.coordinates(curve.publicOf(once))![0] % curve.order;
    const sum = scalars.add(message, scalars.multiply(scalars.from(first), scalars.from(secret)));
    const second = scalars.read(scalars.multiply(sum, scalars.invert(scalars.from(once))));
    if (first !== 0n && second !== 0n) return [first, second];
  }
}

export function verifyHash(curve: Curve, point: Point, hash: Uint8Array, [first, second]: [bigint, bigint]): boolean {
  const { order, scalars } = curve;
  if (first <= 0n || first >= order || second <= 0n || second >= order) return false;
  const inverse = scalars.invert(scalars.from(second));
  const share = (number: bigint) => scalars.read(scalars.multiply(scalars.from(number), inverse));
  const sum = curve.add(curve.publicOf(share(scalarOf(curve, hash))), times(curve, point, share(first)));
  const coordinates = curve.coordinates(sum);
  return coordinates !== undefined && coordinates[0] % order === first;
}
