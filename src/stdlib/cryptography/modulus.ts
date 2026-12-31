// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Arithmetic with the remainders of a large odd number, after Montgomery: a number `x` stands there as `x * R`, and a
 * product needs no division. Its parts have 22 bits, so that many products of two of them add up exactly in a float.
 */
const PART_BITS = 22;
const PART = 2 ** PART_BITS;
/** So many rows of two products each stay below 2 ** 53. */
const ROWS = 128;

/** A remainder in Montgomery's form; only the `Modulus` that made it can read it. */
export type Residue = Float64Array;

function partsOf(number: bigint, count: number): Residue {
  const parts = new Float64Array(count);
  const digits = number.toString(16);
  // Eleven hexadecimal digits are two parts.
  for (let end = digits.length, part = 0; end > 0; end -= 11, part += 2) {
    const both = parseInt(digits.slice(Math.max(0, end - 11), end), 16);
    parts[part] = both % PART;
    if (part + 1 < count) parts[part + 1] = Math.floor(both / PART);
  }
  return parts;
}

function numberOf(parts: Residue): bigint {
  let digits = "";
  for (let part = 0; part < parts.length; part += 2) {
    const both = parts[part]! + (part + 1 < parts.length ? parts[part + 1]! * PART : 0);
    digits = both.toString(16).padStart(11, "0") + digits;
  }
  return BigInt(`0x${digits}`);
}

/** The number that times `odd` leaves -1 when divided by `PART`. */
function negatedInverse(odd: number): number {
  let inverse = 1;
  // Each step doubles the bits that are right.
  for (let bits = 1; bits < PART_BITS; bits *= 2) inverse = Math.imul(inverse, 2 - Math.imul(odd, inverse));
  return -inverse & (PART - 1);
}

export class Modulus {
  readonly number: bigint;
  readonly one: Residue;
  readonly #count: number;
  readonly #parts: Residue;
  readonly #inverse: number;
  /** `R * R`, which brings a number into the form. */
  readonly #square: Residue;
  readonly #sum: Residue;

  constructor(number: bigint) {
    this.number = number;
    // Two bits more than the number has, so that a sum of two remainders fits as well, and two parts for `multiply`.
    this.#count = Math.max(2, Math.ceil((number.toString(16).length * 4 + 2) / PART_BITS));
    this.#parts = partsOf(number, this.#count);
    this.#inverse = negatedInverse(this.#parts[0]!);
    this.#sum = new Float64Array(this.#count + 1);
    const radix = 1n << BigInt(this.#count * PART_BITS);
    this.#square = partsOf((radix * radix) % number, this.#count);
    this.one = partsOf(radix % number, this.#count);
  }

  from(number: bigint): Residue {
    const rest = number % this.number;
    return this.multiply(partsOf(rest < 0n ? rest + this.number : rest, this.#count), this.#square);
  }
  read(residue: Residue): bigint {
    const unit = new Float64Array(this.#count);
    unit[0] = 1;
    return numberOf(this.multiply(residue, unit));
  }

  multiply(first: Residue, second: Residue): Residue {
    const [sum, parts, count, inverse] = [this.#sum, this.#parts, this.#count, this.#inverse];
    sum.fill(0);
    for (let row = 0; row < count; row++) {
      const factor = first[row]!;
      const low = (sum[0]! + factor * second[0]!) % PART;
      const times = (low * inverse) % PART;
      const carry = (sum[0]! + factor * second[0]! + times * parts[0]!) / PART;
      for (let at = 1; at < count; at++) sum[at - 1] = sum[at]! + factor * second[at]! + times * parts[at]!;
      sum[0] = sum[0]! + carry;
      sum[count - 1] = 0;
      if (row % ROWS === ROWS - 1) this.#carry(sum);
    }
    this.#carry(sum);
    return this.#reduced(sum);
  }
  add(first: Residue, second: Residue): Residue {
    const sum = this.#sum;
    for (let at = 0; at < this.#count; at++) sum[at] = first[at]! + second[at]!;
    this.#carry(sum);
    return this.#reduced(sum);
  }
  subtract(first: Residue, second: Residue): Residue {
    const [sum, parts] = [this.#sum, this.#parts];
    for (let at = 0; at < this.#count; at++) sum[at] = first[at]! - second[at]! + parts[at]!;
    this.#carry(sum);
    return this.#reduced(sum);
  }
  isZero(residue: Residue): boolean {
    let bits = 0;
    for (let at = 0; at < this.#count; at++) bits |= residue[at]!;
    return bits === 0;
  }
  equals(first: Residue, second: Residue): boolean {
    return this.isZero(this.subtract(first, second));
  }

  /** Four bits of the exponent at a time, each time with a product, whatever the bits are. */
  power(base: Residue, exponent: bigint): Residue {
    const powers = [this.one, base];
    for (let index = 2; index < 16; index++) powers.push(this.multiply(powers[index - 1]!, base));
    let result = this.one;
    for (const digit of exponent.toString(16)) {
      for (let step = 0; step < 4; step++) result = this.multiply(result, result);
      result = this.multiply(result, powers[parseInt(digit, 16)]!);
    }
    return result;
  }
  /** One divided by `residue`, where the modulus is a prime. */
  invert(residue: Residue): Residue {
    return this.power(residue, this.number - 2n);
  }

  #carry(sum: Residue): void {
    let carry = 0;
    for (let at = 0; at < this.#count; at++) {
      const value = sum[at]! + carry;
      carry = Math.floor(value / PART);
      sum[at] = value - carry * PART;
    }
  }
  /** `sum` less the modulus where it is not below it. */
  #reduced(sum: Residue): Residue {
    const [parts, count] = [this.#parts, this.#count];
    const less = new Float64Array(count);
    let borrow = 0;
    for (let at = 0; at < count; at++) {
      const value = sum[at]! - parts[at]! + borrow;
      borrow = value < 0 ? -1 : 0;
      less[at] = value - borrow * PART;
    }
    if (borrow === 0) return less;
    for (let at = 0; at < count; at++) less[at] = sum[at]!;
    return less;
  }
}

/** `base ** exponent` with the odd `modulus`. */
export function powerOf(base: bigint, exponent: bigint, modulus: bigint): bigint {
  const numbers = new Modulus(modulus);
  return numbers.read(numbers.power(numbers.from(base), exponent));
}
