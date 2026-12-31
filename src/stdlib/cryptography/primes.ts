// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Prime numbers: whether a number is one, as Miller and Rabin ask, and drawing one. */
import type { Residue } from "./modulus.js";
import { Modulus } from "./modulus.js";
import { numberOfBytes } from "./number-bytes.js";
import type { Fill } from "./random.js";

/** Products of the odd primes below 2,000, which rule most numbers out: one division of a large number serves many. */
let products: [bigint, number[]][] | undefined;
function smallPrimes(): [bigint, number[]][] {
  if (products !== undefined) return products;
  products = [];
  const primes: number[] = [];
  for (let number = 3; number < 2000; number += 2) {
    if (primes.some((prime) => number % prime === 0)) continue;
    primes.push(number);
    const last = products.at(-1);
    if (last !== undefined && last[0] * BigInt(number) < 2n ** 50n) {
      last[0] *= BigInt(number);
      last[1].push(number);
    } else products.push([BigInt(number), [number]]);
  }
  return products;
}

/** The fewest rounds after which OpenSSL trusts a number of so many bits. */
const leastRounds = (bits: number): number => (bits > 2048 ? 128 : 64);

/** Whether `witness` leaves open that the modulus, which is `odd * 2 ** twos + 1`, is a prime. */
function passes(numbers: Modulus, witness: Residue, odd: bigint, twos: number): boolean {
  const last = numbers.subtract(numbers.from(0n), numbers.one);
  let value = numbers.power(witness, odd);
  if (numbers.equals(value, numbers.one) || numbers.equals(value, last)) return true;
  for (let round = 1; round < twos; round++) {
    value = numbers.multiply(value, value);
    if (numbers.equals(value, last)) return true;
  }
  return false;
}

export function isPrime(number: bigint, fill: Fill, rounds = 0): boolean {
  if (number < 3n || number % 2n === 0n) return number === 2n;
  for (const [product, primes] of smallPrimes()) {
    const rest = Number(number % product);
    for (const prime of primes) if (rest % prime === 0) return number === BigInt(prime);
  }
  let [odd, twos] = [number - 1n, 0];
  for (; odd % 2n === 0n; twos++) odd /= 2n;
  const numbers = new Modulus(number);
  const digits = number.toString(16).length;
  for (let round = Math.max(rounds, leastRounds(4 * digits)); round > 0; round--) {
    const witness = 2n + (numberOfBytes(fill(new Uint8Array(digits))) % (number - 3n));
    if (!passes(numbers, numbers.from(witness), odd, twos)) return false;
  }
  return true;
}

/** What a prime has to be besides: `rest` when divided by `step`, and safe where half of it is a prime too. */
interface PrimeWish {
  readonly isSafe?: boolean;
  readonly step?: bigint | undefined;
  readonly rest?: bigint | undefined;
}

/** A prime of `size` bits. */
export function randomPrime(size: number, fill: Fill, { isSafe = false, step, rest }: PrimeWish = {}): bigint {
  const top = 1n << BigInt(size - 1);
  // As OpenSSL, which sets the second bit too where the caller asks for no remainder.
  const low = step === undefined ? top | (top >> 1n) : top;
  const by = step ?? 2n;
  const left = rest ?? (isSafe && step !== undefined ? 3n : 1n);
  for (;;) {
    const drawn = low | (numberOfBytes(fill(new Uint8Array(Math.ceil(size / 8)))) & (top - 1n));
    const candidate = drawn - (drawn % by) + left;
    if (candidate < top || candidate >= top * 2n || !isPrime(candidate, fill)) continue;
    if (!isSafe || isPrime((candidate - 1n) / 2n, fill)) return candidate;
  }
}
