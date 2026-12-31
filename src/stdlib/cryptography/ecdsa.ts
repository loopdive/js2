// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Signatures with elliptic curves: ECDSA (FIPS 186-5). */
import { times } from "./group.js";
import { bitsOf, numberOfBytes } from "./number-bytes.js";
import type { Curve } from "./weierstrass.js";

type Point = Curve["base"];

/** The first bits of `hash`, as many as the order has. */
function scalarOf(curve: Curve, hash: Uint8Array): bigint {
  const surplus = 8 * hash.length - bitsOf(curve.order);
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
  if (!curve.isScalar(first) || !curve.isScalar(second)) return false;
  const inverse = scalars.invert(scalars.from(second));
  const share = (number: bigint) => scalars.read(scalars.multiply(scalars.from(number), inverse));
  const sum = curve.add(curve.publicOf(share(scalarOf(curve, hash))), times(curve, point, share(first)));
  const coordinates = curve.coordinates(sum);
  return coordinates !== undefined && coordinates[0] % order === first;
}
