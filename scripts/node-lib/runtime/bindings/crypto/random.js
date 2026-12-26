// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Random bytes, of the host alone, and prime numbers (`src/crypto/crypto_random.cc`). */
const { library } = requireBuiltin;
const { bytesOf, failure } = library.internalBinding("crypto/bytes");
const { Job } = library.internalBinding("crypto/jobs");
const { fillRandomly } = library.internalBinding("cryptography/random");

const randomFillSync = (buffer, offset, size) => {
  fillRandomly(bytesOf(buffer).subarray(offset, offset + size));
};

class RandomBytesJob extends Job {
  constructor(mode, buffer, offset, size) {
    super(mode, () => randomFillSync(buffer, offset, size));
  }
}

const numberOf = (bytes) => bytes.reduce((number, byte) => (number << 8n) | BigInt(byte), 0n);

function bytesOfNumber(number, length) {
  const bytes = new Uint8Array(length);
  for (let index = length - 1, rest = number; rest > 0n; index--, rest >>= 8n) bytes[index] = Number(rest & 0xffn);
  return bytes;
}

const SMALL_PRIMES = [2n, 3n, 5n, 7n, 11n, 13n, 17n, 19n, 23n, 29n, 31n, 37n];
/** The fewest rounds of Miller and Rabin after which OpenSSL trusts a number of so many bits. */
const leastRounds = (bits) => (bits > 2048 ? 128 : 64);

function power(base, exponent, modulus) {
  let result = 1n;
  for (let square = base % modulus, rest = exponent; rest > 0n; rest >>= 1n) {
    if (rest & 1n) result = (result * square) % modulus;
    square = (square * square) % modulus;
  }
  return result;
}

/** Whether `witness` leaves open that `number`, which is `odd * 2 ** twos + 1`, is a prime. */
function passes(witness, number, odd, twos) {
  let value = power(witness, odd, number);
  if (value === 1n || value === number - 1n) return true;
  for (let round = 1; round < twos; round++) {
    value = (value * value) % number;
    if (value === number - 1n) return true;
  }
  return false;
}

function isPrime(number, rounds = 0) {
  if (number < 2n) return false;
  for (const prime of SMALL_PRIMES) if (number % prime === 0n) return number === prime;
  let odd = number - 1n;
  let twos = 0;
  for (; (odd & 1n) === 0n; twos++) odd >>= 1n;
  const digits = number.toString(16).length;
  for (let round = Math.max(rounds, leastRounds(4 * digits)); round > 0; round--) {
    const witness = 2n + (numberOf(fillRandomly(new Uint8Array(digits))) % (number - 3n));
    if (!passes(witness, number, odd, twos)) return false;
  }
  return true;
}

/** A prime of `size` bits that leaves `rem` when divided by `add`. */
function randomPrime(size, isSafe, add, rem) {
  const top = 1n << BigInt(size - 1);
  // As OpenSSL, which sets the second bit too where the caller asks for no remainder.
  const low = add === undefined ? top | (top >> 1n) : top;
  const step = add ?? 2n;
  const rest = rem ?? (isSafe && add !== undefined ? 3n : 1n);
  for (;;) {
    const drawn = low | (numberOf(fillRandomly(new Uint8Array(Math.ceil(size / 8)))) & (top - 1n));
    const candidate = drawn - (drawn % step) + rest;
    if (candidate < top || candidate >= top * 2n || !isPrime(candidate)) continue;
    if (!isSafe || isPrime((candidate - 1n) / 2n)) return candidate;
  }
}

class RandomPrimeJob extends Job {
  constructor(mode, size, isSafe, add, rem) {
    const [step, rest] = [add, rem].map((bytes) => (bytes === undefined ? undefined : numberOf(bytesOf(bytes))));
    const refusal = (message) => failure(new RangeError(message), "ERR_OUT_OF_RANGE");
    if (step !== undefined) {
      if (step.toString(2).length > size) throw refusal("invalid options.add");
      if (rest !== undefined && step <= rest) throw refusal("invalid options.rem");
    }
    super(mode, () => {
      // With its two highest bits set, no number of four or five bits is a safe prime.
      const hasNone = isSafe && (size < 3 || (step === undefined && (size === 4 || size === 5)));
      if (size < 2 || hasNone) throw new Error("error:01800076:bignum routines::bits too small");
      return bytesOfNumber(randomPrime(size, isSafe, step, rest), Math.ceil(size / 8)).buffer;
    });
  }
}

class CheckPrimeJob extends Job {
  constructor(mode, candidate, rounds) {
    const number = numberOf(bytesOf(candidate));
    super(mode, () => isPrime(number, rounds));
  }
}

module.exports = { randomFillSync, RandomBytesJob, RandomPrimeJob, CheckPrimeJob };
