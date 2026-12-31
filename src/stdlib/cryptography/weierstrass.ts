// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Elliptic curves `y² = x³ + ax + b`: NIST's, and others of that form. */
import type { Group } from "./group.js";
import { squareRoot, times } from "./group.js";
import type { Residue } from "./modulus.js";
import { Modulus } from "./modulus.js";
import { bitsOf, bytesOfNumber, numberOfBytes } from "./number-bytes.js";

/** In hexadecimal digits; `base` is a point as bytes. */
export interface CurveNumbers {
  readonly prime: string;
  readonly a: string;
  readonly b: string;
  readonly base: string;
  readonly order: string;
}

/** `x / z` and `y / z`; the point that adds nothing has a `z` of zero. */
interface Point {
  readonly x: Residue;
  readonly y: Residue;
  readonly z: Residue;
}

export class Curve implements Group<Point> {
  readonly order: bigint;
  /** The bytes of a coordinate. */
  readonly size: number;
  readonly zero: Point;
  readonly base: Point;
  /** Remainders by the order, for signatures. */
  readonly scalars: Modulus;
  readonly #field: Modulus;
  readonly #a: Residue;
  readonly #b: Residue;
  readonly #tripleB: Residue;

  constructor({ prime, a, b, base, order }: CurveNumbers) {
    const number = (digits: string) => BigInt(`0x${digits}`);
    const field = new Modulus(number(prime));
    this.#field = field;
    this.order = number(order);
    this.scalars = new Modulus(this.order);
    this.size = Math.ceil(bitsOf(field.number) / 8);
    this.#a = field.from(number(a));
    this.#b = field.from(number(b));
    this.#tripleB = field.from(3n * number(b));
    this.zero = { x: field.from(0n), y: field.one, z: field.from(0n) };
    this.base = this.pointOf(bytesOfNumber(number(base), 1 + 2 * this.size))!;
  }

  /** One formula for any two points, equal ones too (Renes, Costello and Batina 2015, algorithm 1). */
  add(first: Point, second: Point): Point {
    const field = this.#field;
    const xx = field.multiply(first.x, second.x);
    const yy = field.multiply(first.y, second.y);
    const zz = field.multiply(first.z, second.z);
    const cross = (one: "x" | "y", other: "y" | "z", products: Residue) =>
      field.subtract(
        field.multiply(field.add(first[one], first[other]), field.add(second[one], second[other])),
        products,
      );
    const xy = cross("x", "y", field.add(xx, yy));
    const xz = cross("x", "z", field.add(xx, zz));
    const yz = cross("y", "z", field.add(yy, zz));
    const azz = field.multiply(this.#a, zz);
    const shift = field.add(field.multiply(this.#tripleB, zz), field.multiply(this.#a, xz));
    const [low, high] = [field.subtract(yy, shift), field.add(yy, shift)];
    const slope = field.add(field.add(field.add(xx, xx), xx), azz);
    const rest = field.add(field.multiply(this.#tripleB, xz), field.multiply(this.#a, field.subtract(xx, azz)));
    return {
      x: field.subtract(field.multiply(xy, low), field.multiply(yz, rest)),
      y: field.add(field.multiply(low, high), field.multiply(slope, rest)),
      z: field.add(field.multiply(yz, high), field.multiply(xy, slope)),
    };
  }

  /** The two coordinates, or undefined for the point that adds nothing. */
  coordinates({ x, y, z }: Point): [bigint, bigint] | undefined {
    const field = this.#field;
    if (field.isZero(z)) return undefined;
    const inverse = field.invert(z);
    return [field.read(field.multiply(x, inverse)), field.read(field.multiply(y, inverse))];
  }

  bytesOf(point: Point, isCompressed: boolean): Uint8Array<ArrayBuffer> {
    const [x, y] = this.coordinates(point)!;
    const bytes = new Uint8Array(1 + (isCompressed ? 1 : 2) * this.size);
    bytes[0] = isCompressed ? 2 + Number(y % 2n) : 4;
    bytes.set(bytesOfNumber(x, this.size), 1);
    if (!isCompressed) bytes.set(bytesOfNumber(y, this.size), 1 + this.size);
    return bytes;
  }

  /** The point of `bytes`, or undefined where they name none of the curve. */
  pointOf(bytes: Uint8Array): Point | undefined {
    const [size, form] = [this.size, bytes[0]!];
    const x = numberOfBytes(bytes.subarray(1, 1 + size));
    if (form === 2 || form === 3) return bytes.length === 1 + size ? this.#withX(x, BigInt(form - 2)) : undefined;
    if (bytes.length !== 1 + 2 * size) return undefined;
    const y = numberOfBytes(bytes.subarray(1 + size));
    // The hybrid form names both coordinates, and whether `y` is odd.
    return form === 4 || (form >> 1 === 3 && y % 2n === BigInt(form & 1)) ? this.point(x, y) : undefined;
  }
  point(x: bigint, y: bigint): Point | undefined {
    const field = this.#field;
    if (x >= field.number || y >= field.number) return undefined;
    const point = { x: field.from(x), y: field.from(y), z: field.one };
    return field.equals(field.multiply(point.y, point.y), this.#squareAt(point.x)) ? point : undefined;
  }
  #squareAt(x: Residue): Residue {
    const field = this.#field;
    return field.add(field.multiply(field.add(field.multiply(x, x), this.#a), x), this.#b);
  }
  #withX(x: bigint, last: bigint): Point | undefined {
    const field = this.#field;
    if (x >= field.number) return undefined;
    const root = squareRoot(field, this.#squareAt(field.from(x)));
    if (root === undefined) return undefined;
    const y = field.read(root);
    return this.point(x, y % 2n === last ? y : field.number - y);
  }

  /** Whether `number` can be a secret one, or half of a signature. */
  isScalar(number: bigint): boolean {
    return number > 0n && number < this.order;
  }
  /** The public point of the secret number `scalar`. */
  publicOf(scalar: bigint): Point {
    return times(this, this.base, scalar);
  }
}
