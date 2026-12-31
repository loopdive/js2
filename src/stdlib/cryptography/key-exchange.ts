// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The key exchange of RFC 7748: X25519 and X448, with the first coordinate of a point alone. */
import { Modulus } from "./modulus.js";
import { bitsOf, numberOfReversed, reversedBytes } from "./number-bytes.js";

export class Exchange {
  /** The bytes of a key. */
  readonly size: number;
  readonly #field: Modulus;
  readonly #bits: number;
  readonly #cofactorBits: bigint;
  readonly #factor: bigint;
  readonly #base: bigint;

  /** `factor` is `(a - 2) / 4` of the curve `y² = x³ + ax² + x`, and `base` a coordinate. */
  constructor(prime: bigint, factor: bigint, base: bigint, cofactorBits: bigint) {
    this.#field = new Modulus(prime);
    this.#bits = bitsOf(prime);
    this.size = Math.ceil(this.#bits / 8);
    this.#cofactorBits = cofactorBits;
    this.#factor = factor;
    this.#base = base;
  }

  publicOf(secret: Uint8Array): Uint8Array<ArrayBuffer> {
    return this.#times(secret, this.#base);
  }
  /** What both sides share; only zeros where `key` is one of the few points that give nothing away. */
  shared(secret: Uint8Array, key: Uint8Array): Uint8Array<ArrayBuffer> {
    return this.#times(secret, numberOfReversed(key) & ((1n << BigInt(this.#bits)) - 1n));
  }

  /** Montgomery's ladder: for each bit the same steps, on two points that change places. */
  #times(secret: Uint8Array, coordinate: bigint): Uint8Array<ArrayBuffer> {
    const [field, top] = [this.#field, 1n << BigInt(this.#bits - 1)];
    const scalar = (((numberOfReversed(secret) & (top - 1n)) >> this.#cofactorBits) << this.#cofactorBits) | top;
    const [start, factor] = [field.from(coordinate), field.from(this.#factor)];
    let pair = [
      [field.one, field.from(0n)],
      [start, field.one],
    ] as const;
    for (const digit of scalar.toString(2)) {
      const bit = Number(digit);
      const [one, other] = [pair[bit]!, pair[1 - bit]!];
      const [sum, difference] = [field.add(one[0], one[1]), field.subtract(one[0], one[1])];
      const [high, low] = [field.multiply(sum, sum), field.multiply(difference, difference)];
      const left = field.multiply(field.subtract(other[0], other[1]), sum);
      const right = field.multiply(field.add(other[0], other[1]), difference);
      const [plus, minus] = [field.add(left, right), field.subtract(left, right)];
      const step = field.subtract(high, low);
      const twice = [
        field.multiply(high, low),
        field.multiply(step, field.add(high, field.multiply(factor, step))),
      ] as const;
      const both = [field.multiply(plus, plus), field.multiply(start, field.multiply(minus, minus))] as const;
      pair = bit === 0 ? [twice, both] : [both, twice];
    }
    const [x, z] = pair[0];
    return reversedBytes(field.read(field.multiply(x, field.invert(z))), this.size);
  }
}

export const x25519 = (): Exchange => new Exchange(2n ** 255n - 19n, 121665n, 9n, 3n);
export const x448 = (): Exchange => new Exchange(2n ** 448n - 2n ** 224n - 1n, 39081n, 5n, 2n);
