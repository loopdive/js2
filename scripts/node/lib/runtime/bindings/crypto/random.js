// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
"use strict";
/** Random bytes, of the host alone, and prime numbers (`src/crypto/crypto_random.cc`). */
const { library } = requireBuiltin;
const { bytesOf, failure } = library.internalBinding("crypto/bytes");
const { Job } = library.internalBinding("crypto/jobs");
const { bitsOf, bytesOfNumber, numberOfBytes } = library.internalBinding("cryptography/number-bytes");
const { isPrime, randomPrime } = library.internalBinding("cryptography/primes");
const { fillRandomly } = library.internalBinding("cryptography/random");

const randomFillSync = (buffer, offset, size) => {
  fillRandomly(bytesOf(buffer).subarray(offset, offset + size));
};

class RandomBytesJob extends Job {
  constructor(mode, buffer, offset, size) {
    super(mode, () => randomFillSync(buffer, offset, size));
  }
}

class RandomPrimeJob extends Job {
  constructor(mode, size, isSafe, add, rem) {
    const [step, rest] = [add, rem].map((bytes) => (bytes === undefined ? undefined : numberOfBytes(bytesOf(bytes))));
    const refusal = (message) => failure(new RangeError(message), "ERR_OUT_OF_RANGE");
    if (step !== undefined) {
      if (bitsOf(step) > size) throw refusal("invalid options.add");
      if (rest !== undefined && step <= rest) throw refusal("invalid options.rem");
    }
    super(mode, () => {
      // With its two highest bits set, no number of four or five bits is a safe prime.
      const hasNone = isSafe && (size < 3 || (step === undefined && (size === 4 || size === 5)));
      if (size < 2 || hasNone) throw new Error("error:01800076:bignum routines::bits too small");
      return bytesOfNumber(randomPrime(size, fillRandomly, { isSafe, step, rest }), Math.ceil(size / 8)).buffer;
    });
  }
}

class CheckPrimeJob extends Job {
  constructor(mode, candidate, rounds) {
    const number = numberOfBytes(bytesOf(candidate));
    super(mode, () => isPrime(number, fillRandomly, rounds));
  }
}

module.exports = { randomFillSync, RandomBytesJob, RandomPrimeJob, CheckPrimeJob };
