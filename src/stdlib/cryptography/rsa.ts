// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** RSA (RFC 8017): the keys and the two operations; `rsa-padding.ts` makes a message a number. */
import { powerOf } from "./modulus.js";
import { bitsOf, bytesOfNumber, numberOfBytes } from "./number-bytes.js";
import { randomPrime } from "./primes.js";
import type { Fill } from "./random.js";

export interface RsaPublic {
  readonly n: bigint;
  readonly e: bigint;
}

/** By the names of RFC 7518. */
export interface RsaPrivate extends RsaPublic {
  readonly d: bigint;
  readonly p: bigint;
  readonly q: bigint;
  readonly dp: bigint;
  readonly dq: bigint;
  readonly qi: bigint;
}

/** The bytes of a message and of a signature. */
export const rsaSize = ({ n }: RsaPublic): number => Math.ceil(bitsOf(n) / 8);

/** The number that times `number` leaves 1 when divided by `modulus`, or undefined where they share a divisor. */
function inverseOf(number: bigint, modulus: bigint): bigint | undefined {
  let [first, second] = [modulus, number % modulus];
  let [one, other] = [0n, 1n];
  while (second > 0n) {
    const times = first / second;
    [first, second] = [second, first - times * second];
    [one, other] = [other, one - times * other];
  }
  if (first !== 1n) return undefined;
  return one < 0n ? one + modulus : one;
}

/** The key of two primes, or undefined where `e` does not go with them. */
function rsaKeyOf(p: bigint, q: bigint, e: bigint): RsaPrivate | undefined {
  const [first, second] = [p - 1n, q - 1n];
  let [common, rest] = [first, second];
  while (rest > 0n) [common, rest] = [rest, common % rest];
  const d = inverseOf(e, (first / common) * second);
  const qi = inverseOf(q, p);
  if (d === undefined || qi === undefined) return undefined;
  return { n: p * q, e, d, p, q, dp: d % first, dq: d % second, qi };
}

export function generateRsa(bits: number, e: bigint, fill: Fill): RsaPrivate {
  for (;;) {
    const p = randomPrime(Math.ceil(bits / 2), fill);
    const q = randomPrime(Math.floor(bits / 2), fill);
    // The larger first, as everyone writes them.
    const key = p > q ? rsaKeyOf(p, q, e) : p < q ? rsaKeyOf(q, p, e) : undefined;
    if (key !== undefined && bitsOf(key.n) === bits) return key;
  }
}

/** The bounds of OpenSSL: who shows a key must not choose how long its use takes. */
const [LONGEST_KEY, LONGEST_WITH_ANY_EXPONENT, LONGEST_EXPONENT] = [16384, 3072, 64];
const isBounded = ({ n, e }: RsaPublic): boolean =>
  bitsOf(n) <= LONGEST_KEY && (bitsOf(n) <= LONGEST_WITH_ANY_EXPONENT || bitsOf(e) <= LONGEST_EXPONENT);

/** Whether `number` is one that a key with sense turns into another. */
const takes = (key: RsaPublic, number: bigint): boolean =>
  number < key.n && key.n % 2n === 1n && key.e < key.n && isBounded(key);

/** What anybody can do: undefined where `bytes` are no number below the modulus, or the key is out of bounds. */
export function publicPower(key: RsaPublic, bytes: Uint8Array): Uint8Array<ArrayBuffer> | undefined {
  const number = numberOfBytes(bytes);
  return takes(key, number) ? bytesOfNumber(powerOf(number, key.e, key.n), rsaSize(key)) : undefined;
}

/** With each prime alone, which takes a quarter of the time. */
function powerByPrimes({ p, q, dp, dq, qi }: RsaPrivate, number: bigint): bigint {
  const [first, second] = [powerOf(number, dp, p), powerOf(number, dq, q)];
  const rest = ((((first - second) * qi) % p) + p) % p;
  return second + q * rest;
}

/** What the secret is needed for. */
export function privatePower(key: RsaPrivate, bytes: Uint8Array): Uint8Array<ArrayBuffer> | undefined {
  const { n, e, d, p, q } = key;
  const number = numberOfBytes(bytes);
  if (!takes(key, number)) return undefined;
  const quick = p * q === n ? powerByPrimes(key, number) : undefined;
  // One that is wrong with one prime alone would tell the other prime.
  const isRight = quick !== undefined && powerOf(quick, e, n) === number;
  return bytesOfNumber(isRight ? quick : powerOf(number, d, n), rsaSize(key));
}
