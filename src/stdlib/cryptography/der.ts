// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The binary form that keys and certificates come in (DER, ITU-T X.690): a kind, a length, and the contents. */
import { joined, together } from "./blocks.js";
import { bytesOfNumber, numberOfBytes } from "./number-bytes.js";

/** The first byte of each part. */
const BOOLEAN = 0x01;
export const INTEGER = 0x02;
const BITS = 0x03;
const OCTETS = 0x04;
const NOTHING = 0x05;
const IDENTIFIER = 0x06;
export const SEQUENCE = 0x30;
const SET = 0x31;
/** A part that only its number tells apart. */
const numbered = (number: number): number => 0xa0 | number;

export const hexOf = (bytes: Uint8Array): string =>
  Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");

export function bytesOfHex(digits: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from({ length: digits.length / 2 }, (_, index) =>
    parseInt(digits.slice(2 * index, 2 * index + 2), 16),
  );
}

/** Longer ones exist only to keep a reader busy. */
const LONGEST_IDENTIFIER = 1024;
/** The bytes of an identifier, where each of its numbers is whole and as short as it can be. */
export function checkedIdentifier(bytes: Uint8Array): Uint8Array {
  const isPadded = bytes.some((byte, at) => byte === 0x80 && (at === 0 || bytes[at - 1]! < 0x80));
  if (bytes.length === 0 || bytes.length > LONGEST_IDENTIFIER || bytes.at(-1)! >= 0x80 || isPadded)
    throw new Error("bad identifier");
  return bytes;
}

/** The bytes of an integer, which must be as short as it can be. */
export function checkedInteger(bytes: Uint8Array): Uint8Array {
  const [first, second = 0] = bytes;
  const isPadded = bytes.length > 1 && (second >= 0x80 ? first === 0xff : first === 0);
  if (first === undefined || isPadded) throw new Error("bad number");
  return bytes;
}

/** The bytes of bits: the first byte says how many at the end do not count, and those become 0. */
export function countedBits(bytes: Uint8Array): Uint8Array {
  const [left = 8] = bytes;
  if (left > 7 || (left > 0 && bytes.length === 1)) throw new Error("bad bits");
  const counted = bytes.slice(1);
  if (left > 0) counted[counted.length - 1]! &= 0xff << left;
  return counted;
}

/** Reads one part after the other, and throws where the next is not what the caller asks for. */
export class DerReader {
  readonly bytes: Uint8Array;
  #at = 0;

  constructor(bytes: Uint8Array) {
    this.bytes = bytes;
  }
  static outer(bytes: Uint8Array): DerReader {
    return new DerReader(bytes).sequence();
  }

  /** The kind of the next part, or undefined at the end. */
  get kind(): number | undefined {
    return this.bytes[this.#at];
  }
  has(number: number): boolean {
    return this.kind === numbered(number);
  }
  /** The next part with its kind and length, whatever it is. */
  whole(): Uint8Array {
    const start = this.#at;
    this.#contents(this.kind);
    return this.bytes.subarray(start, this.#at);
  }
  #contents(kind: number | undefined): Uint8Array {
    if (kind === undefined || this.kind !== kind) throw new Error("wrong tag");
    let [length, start] = [this.bytes[this.#at + 1]!, this.#at + 2];
    // DER does not know a length that comes later, for which 0x80 stands.
    if (length >= 0x80) {
      const count = length - 0x80;
      if (count === 0) throw new Error("no length");
      length = Number(numberOfBytes(this.bytes.subarray(start, start + count)));
      start += count;
    }
    if (!(start + length <= this.bytes.length)) throw new Error("too long");
    this.#at = start + length;
    return this.bytes.subarray(start, this.#at);
  }

  /** What is inside the next part, whatever it is. */
  contents(): Uint8Array {
    return this.#contents(this.kind);
  }

  /** Throws where a part is left that nobody asked for. */
  end(): void {
    if (this.kind !== undefined) throw new Error("more than expected");
  }

  /** What `read` makes of the parts, which must be all. */
  exactly<Contents>(read: (reader: this) => Contents): Contents {
    const contents = read(this);
    this.end();
    return contents;
  }
  /** What `read` makes of each part up to the end. */
  all<Contents>(read: (reader: this) => Contents): Contents[] {
    const contents: Contents[] = [];
    while (this.kind !== undefined) contents.push(read(this));
    return contents;
  }

  sequence(): DerReader {
    return new DerReader(this.#contents(SEQUENCE));
  }
  set(): DerReader {
    return new DerReader(this.#contents(SET));
  }
  /** What is inside the part with that number. */
  numbered(number: number): DerReader {
    return new DerReader(this.#contents(numbered(number)));
  }
  /** With the sign in the highest bit. */
  integerBytes(): Uint8Array {
    return checkedInteger(this.#contents(INTEGER));
  }
  integer(): bigint {
    const bytes = this.integerBytes();
    if (bytes[0]! >= 0x80) throw new Error("negative number");
    return numberOfBytes(bytes);
  }
  /** In hexadecimal digits. */
  identifier(): string {
    return hexOf(checkedIdentifier(this.#contents(IDENTIFIER)));
  }
  /** A flag, which is not there where it is false. */
  flag(): boolean {
    if (this.kind !== BOOLEAN) return false;
    const bytes = this.contents();
    if (bytes.length !== 1) throw new Error("bad flag");
    return bytes[0] !== 0;
  }
  octets(): Uint8Array {
    return this.#contents(OCTETS);
  }
  /** Bits of any number. */
  anyBits(): Uint8Array {
    return countedBits(this.#contents(BITS));
  }
  /** Bits that fill whole bytes. */
  bits(): Uint8Array {
    const bytes = this.#contents(BITS);
    if (bytes[0] !== 0) throw new Error("bits left");
    return bytes.subarray(1);
  }
}

export function part(kind: number, contents: Uint8Array): Uint8Array<ArrayBuffer> {
  const { length } = contents;
  if (length < 0x80) return joined([kind, length], contents);
  const size = bytesOfNumber(BigInt(length));
  return joined(joined([kind, 0x80 | size.length], size), contents);
}

export const sequence = (...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => part(SEQUENCE, together(parts));
export const numberedPart = (number: number, ...parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> =>
  part(numbered(number), together(parts));
export const identifier = (digits: string): Uint8Array<ArrayBuffer> => part(IDENTIFIER, bytesOfHex(digits));
export const octets = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => part(OCTETS, bytes);
export const bits = (bytes: Uint8Array): Uint8Array<ArrayBuffer> => part(BITS, joined([0], bytes));
export const nothing = (): Uint8Array<ArrayBuffer> => part(NOTHING, new Uint8Array(0));
export function integer(number: bigint | number): Uint8Array<ArrayBuffer> {
  const bytes = bytesOfNumber(BigInt(number));
  // The highest bit would make it negative.
  return part(INTEGER, bytes[0]! >= 0x80 ? joined([0], bytes) : bytes);
}
