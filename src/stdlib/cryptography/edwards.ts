// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Signatures with the Edwards curves of RFC 8032: Ed25519 and Ed448. */
import type { MakeHasher } from "./block-hasher.js";
import type { Group } from "./group.js";
import { squareRoot, times } from "./group.js";
import { shake } from "./keccak.js";
import type { Residue } from "./modulus.js";
import { Modulus } from "./modulus.js";
import { bitsOf, bytesOfText, numberOfReversed, reversedBytes } from "./number-bytes.js";
import { sha512 } from "./sha512.js";

/** The curve `ax² + y² = 1 + dx²y²`, and how its signatures are made. */
interface EdwardsNumbers {
  readonly prime: bigint;
  readonly a: bigint;
  /** `d`, as a fraction. */
  readonly d: readonly [bigint, bigint];
  readonly base: readonly [bigint, bigint];
  readonly order: bigint;
  readonly make: MakeHasher;
  /** The lowest bits of a secret number that are zero: the curve has 2 to that power times `order` points. */
  readonly cofactorBits: number;
  /** What the hash begins with where a context is given. */
  readonly label: string;
  readonly isAlwaysLabelled: boolean;
}

/** `x / z`, `y / z`, and `t` is `xy / z`. */
interface Point {
  readonly x: Residue;
  readonly y: Residue;
  readonly z: Residue;
  readonly t: Residue;
}

class Edwards implements Group<Point> {
  readonly order: bigint;
  readonly zero: Point;
  /** The bytes of a key, and of each half of a signature. */
  readonly size: number;
  readonly #field: Modulus;
  readonly #a: Residue;
  readonly #d: Residue;
  readonly #base: Point;
  readonly #numbers: EdwardsNumbers;

  constructor(numbers: EdwardsNumbers) {
    const field = new Modulus(numbers.prime);
    const [above, below] = numbers.d.map((number) => field.from(number));
    this.#numbers = numbers;
    this.#field = field;
    this.order = numbers.order;
    this.#a = field.from(numbers.a);
    this.#d = field.multiply(above!, field.invert(below!));
    this.zero = { x: field.from(0n), y: field.one, z: field.one, t: field.from(0n) };
    this.#base = this.#point(field.from(numbers.base[0]), field.from(numbers.base[1]));
    // A coordinate, and one bit more for the sign of the other.
    this.size = Math.ceil((bitsOf(numbers.prime) + 1) / 8);
  }

  #point(x: Residue, y: Residue): Point {
    return { x, y, z: this.#field.one, t: this.#field.multiply(x, y) };
  }
  /** One formula for any two points, equal ones too (Hisil and others 2008). */
  add(first: Point, second: Point): Point {
    const field = this.#field;
    const xx = field.multiply(first.x, second.x);
    const yy = field.multiply(first.y, second.y);
    const zz = field.multiply(first.z, second.z);
    const shift = field.multiply(this.#d, field.multiply(first.t, second.t));
    const sums = field.multiply(field.add(first.x, first.y), field.add(second.x, second.y));
    const xy = field.subtract(sums, field.add(xx, yy));
    const [low, high] = [field.subtract(zz, shift), field.add(zz, shift)];
    const rest = field.subtract(yy, field.multiply(this.#a, xx));
    return {
      x: field.multiply(xy, low),
      y: field.multiply(high, rest),
      z: field.multiply(low, high),
      t: field.multiply(xy, rest),
    };
  }

  #bytesOf({ x, y, z }: Point): Uint8Array<ArrayBuffer> {
    const field = this.#field;
    const inverse = field.invert(z);
    const bytes = reversedBytes(field.read(field.multiply(y, inverse)), this.size);
    const isOdd = field.read(field.multiply(x, inverse)) % 2n === 1n;
    if (isOdd) bytes[this.size - 1]! |= 0x80;
    return bytes;
  }
  #pointOf(bytes: Uint8Array): Point | undefined {
    const field = this.#field;
    const coordinate = new Uint8Array(bytes);
    coordinate[this.size - 1]! &= 0x7f;
    const number = numberOfReversed(coordinate);
    if (number >= field.number) return undefined;
    const y = field.from(number);
    const square = field.multiply(y, y);
    const below = field.subtract(this.#a, field.multiply(this.#d, square));
    const x = squareRoot(field, field.multiply(field.subtract(field.one, square), field.invert(below)));
    if (x === undefined) return undefined;
    const isOdd = bytes[this.size - 1]! >= 0x80;
    if (isOdd && field.isZero(x)) return undefined;
    return this.#point((field.read(x) % 2n === 1n) === isOdd ? x : field.subtract(field.from(0n), x), y);
  }

  /** The secret number and what makes each message its own. */
  #secretsOf(seed: Uint8Array): [bigint, Uint8Array] {
    const { make, cofactorBits, prime } = this.#numbers;
    const hash = this.#hash(make(), seed);
    const secret = hash.slice(0, this.size);
    const top = bitsOf(prime) - 1;
    secret[0]! &= 0xff << cofactorBits;
    const number = numberOfReversed(secret) & ((1n << BigInt(top)) - 1n);
    return [number | (1n << BigInt(top)), hash.subarray(this.size)];
  }
  #hash(hasher: ReturnType<MakeHasher>, ...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
    for (const part of parts) hasher.update(part);
    return hasher.finish(2 * this.size);
  }
  #number(context: Uint8Array, ...parts: readonly Uint8Array[]): bigint {
    const { make, label, isAlwaysLabelled } = this.#numbers;
    const hasher = make();
    if (isAlwaysLabelled || context.length > 0) {
      hasher.update(bytesOfText(label));
      hasher.update(Uint8Array.of(0, context.length));
      hasher.update(context);
    }
    return numberOfReversed(this.#hash(hasher, ...parts)) % this.order;
  }

  publicOf(seed: Uint8Array): Uint8Array<ArrayBuffer> {
    return this.#bytesOf(times(this, this.#base, this.#secretsOf(seed)[0] % this.order));
  }
  sign(seed: Uint8Array, message: Uint8Array, context: Uint8Array): Uint8Array<ArrayBuffer> {
    const [secret, prefix] = this.#secretsOf(seed);
    const key = this.#bytesOf(times(this, this.#base, secret % this.order));
    const once = this.#number(context, prefix, message);
    const first = this.#bytesOf(times(this, this.#base, once));
    const signature = new Uint8Array(2 * this.size);
    signature.set(first);
    const sum = (once + this.#number(context, first, key, message) * secret) % this.order;
    signature.set(reversedBytes(sum, this.size), this.size);
    return signature;
  }
  verify(key: Uint8Array, message: Uint8Array, signature: Uint8Array, context: Uint8Array): boolean {
    if (signature.length !== 2 * this.size) return false;
    const point = this.#pointOf(key);
    const first = signature.subarray(0, this.size);
    const scalar = numberOfReversed(signature.subarray(this.size));
    if (point === undefined || scalar >= this.order || this.#isSmall(point)) return false;
    const opposite = { ...point, x: this.#negated(point.x), t: this.#negated(point.t) };
    const share = times(this, opposite, this.#number(context, first, key, message));
    const bytes = this.#bytesOf(this.add(times(this, this.#base, scalar), share));
    return bytes.every((byte, index) => byte === first[index]);
  }
  /** Whether it is one of the few points that come to nothing soon: anybody can sign for them. */
  #isSmall(point: Point): boolean {
    let sum = point;
    for (let bit = 0; bit < this.#numbers.cofactorBits; bit++) sum = this.add(sum, sum);
    return this.#field.isZero(sum.x) && this.#field.equals(sum.y, sum.z);
  }
  #negated(number: Residue): Residue {
    return this.#field.subtract(this.#field.from(0n), number);
  }
}

export const ed25519 = (): Edwards =>
  new Edwards({
    prime: 2n ** 255n - 19n,
    a: -1n,
    d: [-121665n, 121666n],
    base: [
      0x216936d3cd6e53fec0a4e231fdd6dc5c692cc7609525a7b2c9562d608f25d51an,
      0x6666666666666666666666666666666666666666666666666666666666666658n,
    ],
    order: 2n ** 252n + 0x14def9dea2f79cd65812631a5cf5d3edn,
    make: sha512,
    cofactorBits: 3,
    label: "SigEd25519 no Ed25519 collisions",
    isAlwaysLabelled: false,
  });

export const ed448 = (): Edwards =>
  new Edwards({
    prime: 2n ** 448n - 2n ** 224n - 1n,
    a: 1n,
    d: [-39081n, 1n],
    base: [
      0x4f1970c66bed0ded221d15a622bf36da9e146570470f1767ea6de324a3d3a46412ae1af72ab66511433b80e18b00938e2626a82bc70cc05en,
      0x693f46716eb6bc248876203756c9c7624bea73736ca3984087789c1e05a0c2d73ad3ff1ce67c39c4fdbd132c4ed7c8ad9808795bf230fa14n,
    ],
    order: 2n ** 446n - 0x8335dc163bb124b65129c96fde933d8d723a70aadc873d6d54a7bb0dn,
    make: shake(32, 114),
    cofactorBits: 2,
    label: "SigEd448",
    isAlwaysLabelled: true,
  });
