// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9388) Plain data as one block of 32-bit words. Equal data has equal words, whatever objects it shares, so the words
// can be compared and hashed. They hold no pointer: a file, another thread or shared memory can take them as they are.
//
//   header   the number of all words, the checksum, where the shapes, the string lengths and the characters start
//   values   depth first; the low three bits of a word say what it is, the others hold a number or an index
//   shapes   per shape the number of its keys and their strings
//   strings  the length of each, then the UTF-16 characters of all

/** Which fields are not just their value. */
export interface FlatFields {
  /** Those that may hold what belongs to the caller's program, and are then a number of the caller's. */
  readonly numbered: { has(key: string): boolean };
  /** Those that often hold the same object. Its words are there once. */
  readonly repeated: { has(key: string): boolean };
}

/** The number that stands for the value of a numbered field, or undefined where the value speaks for itself. */
export type NumberOf = (holder: object, key: string, value: unknown) => number | undefined;

/** The data holds something the words cannot say. */
export class NotFlat extends Error {}

const INTEGER = 0;
const DOUBLE = 1;
const STRING = 2;
const OBJECT = 3;
const ARRAY = 4;
const CONSTANT = 5;
const NUMBERED = 6;
/** A repeated value, by where its words are, or a bigint, by its digits: told apart by the lowest bit of the index. */
const OTHER = 7;

const CONSTANTS: readonly unknown[] = [undefined, null, true, false];
const HEADER_WORDS = 5;
/** The longest value without parts: a double. */
const VALUE_WORDS = 3;

const double = new Float64Array(1);
/** The bits, because `0 / 0` folded on one processor is another NaN than on the next, and the encoder writes either. */
const doubleBits = new Int32Array(double.buffer);

/** The keys of an object in their order. Kept for the process: the IR has some hundred shapes. */
interface Shape {
  readonly keys: readonly string[];
  readonly next: Map<string, Shape>;
}
const NO_KEYS: Shape = { keys: [], next: new Map() };

function shapeOf(value: object): Shape {
  let shape = NO_KEYS;
  for (const key in value) {
    let next = shape.next.get(key);
    if (!next) {
      if (key === "__proto__") throw new NotFlat("a key that sets the prototype when it is read back");
      shape.next.set(key, (next = { keys: [...shape.keys, key], next: new Map() }));
    }
    shape = next;
  }
  return shape;
}

let scratch = new Int32Array(1 << 16);

function checksumOf(words: Int32Array): number {
  let sum = 0;
  for (let at = 2; at < words.length; at++) sum = Math.imul(sum ^ words[at]!, 0x01000193) + at;
  return sum | 0;
}

class FlatWriter {
  #at = HEADER_WORDS;
  readonly #strings = new Map<string, number>();
  readonly #shapes = new Map<Shape, number>();
  /** Where the words of a repeated value are, by the object, and by a sum of its words. */
  readonly #seen = new Map<object, number>();
  readonly #bySum = new Map<number, number[]>();
  #repeats = true;

  constructor(
    readonly fields: FlatFields,
    readonly numberOf: NumberOf,
  ) {}

  bytes(data: unknown): Uint8Array {
    this.#value(data);
    const shapes = this.#at;
    for (const { keys } of this.#shapes.keys()) {
      this.#room(keys.length + 1);
      scratch[this.#at++] = keys.length;
      for (const key of keys) scratch[this.#at++] = this.#string(key);
    }
    const lengths = this.#at;
    this.#room(this.#strings.size);
    for (const text of this.#strings.keys()) scratch[this.#at++] = text.length;
    const characters = this.#at;
    const all = [...this.#strings.keys()].join("");
    this.#room((all.length >> 1) + 1);
    scratch[this.#at + (all.length >> 1)] = 0;
    const units = new Uint16Array(scratch.buffer, characters * 4, all.length);
    for (let i = 0; i < all.length; i++) units[i] = all.charCodeAt(i);
    this.#at += (all.length + 1) >> 1;

    const words = scratch.slice(0, this.#at);
    words.set([words.length, 0, shapes, lengths, characters]);
    words[1] = checksumOf(words);
    return new Uint8Array(words.buffer);
  }

  #room(words: number): void {
    const needed = this.#at + words;
    if (needed <= scratch.length) return;
    const larger = new Int32Array(needed * 2);
    larger.set(scratch);
    scratch = larger;
  }

  #string(text: string): number {
    let index = this.#strings.get(text);
    if (index === undefined) this.#strings.set(text, (index = this.#strings.size));
    return index;
  }

  /** The first word of a value, with room for the rest of it. */
  #word(kind: number, index: number): void {
    this.#room(VALUE_WORDS);
    scratch[this.#at++] = (index << 3) | kind;
  }

  #value(value: unknown): void {
    if (typeof value === "number") this.#number(value);
    else if (typeof value === "string") this.#word(STRING, this.#string(value));
    else if (typeof value === "bigint") this.#word(OTHER, this.#string(String(value)) * 2 + 1);
    else if (typeof value !== "object" || value === null) {
      const index = CONSTANTS.indexOf(value);
      if (index < 0) throw new NotFlat(`no plain data: ${typeof value}`);
      this.#word(CONSTANT, index);
    } else if (Array.isArray(value)) this.#array(value);
    else this.#object(value as Record<string, unknown>);
  }

  #number(value: number): void {
    if ((value << 3) >> 3 === value && !Object.is(value, -0)) this.#word(INTEGER, value);
    else {
      this.#word(DOUBLE, 0);
      double[0] = value;
      scratch[this.#at++] = doubleBits[0]!;
      scratch[this.#at++] = doubleBits[1]!;
    }
  }

  #array(values: readonly unknown[]): void {
    this.#word(ARRAY, values.length);
    for (let i = 0; i < values.length; i++) this.#value(values[i]);
  }

  #object(holder: Record<string, unknown>): void {
    // A class shape has a symbol for a key and may refer to itself; a map has no words here.
    if (Object.getPrototypeOf(holder) !== Object.prototype || Object.getOwnPropertySymbols(holder).length > 0)
      throw new NotFlat("no plain object");
    const shape = shapeOf(holder);
    let index = this.#shapes.get(shape);
    if (index === undefined) this.#shapes.set(shape, (index = this.#shapes.size));
    this.#word(OBJECT, index);
    for (const key of shape.keys) {
      const value = holder[key];
      const number = this.fields.numbered.has(key) ? this.numberOf(holder, key, value) : undefined;
      if (number !== undefined) this.#word(NUMBERED, number);
      else if (this.#repeats && typeof value === "object" && value !== null && this.fields.repeated.has(key))
        this.#repeated(value);
      else this.#value(value);
    }
  }

  /** The words are what decides, not the object: two objects may say the same, and then must read the same. */
  #repeated(value: object): void {
    let start = this.#seen.get(value);
    if (start === undefined) {
      const from = this.#at;
      this.#repeats = false;
      this.#value(value);
      this.#repeats = true;
      start = this.#sameWords(from);
      this.#seen.set(value, start);
      if (start === from) return;
      this.#at = from;
    }
    this.#word(OTHER, start * 2);
  }

  /** Where the words from `from` on were written first. */
  #sameWords(from: number): number {
    const length = this.#at - from;
    let sum = length;
    for (let at = from; at < this.#at; at++) sum = (Math.imul(sum, 31) + scratch[at]!) | 0;
    const starts = this.#bySum.get(sum);
    if (!starts) this.#bySum.set(sum, [from]);
    else {
      for (const start of starts) {
        let same = 0;
        while (same < length && scratch[start + same] === scratch[from + same]) same++;
        if (same === length) return start;
      }
      starts.push(from);
    }
    return from;
  }
}

class FlatReader {
  #at = HEADER_WORDS;
  readonly #strings: string[] = [];
  readonly #shapes: string[][] = [];
  readonly #repeated = new Map<number, unknown>();

  constructor(
    readonly words: Int32Array,
    readonly fields: FlatFields,
    readonly meaningOf: (number: number) => unknown,
  ) {
    const [, , shapes, lengths, characters] = words as unknown as [number, number, number, number, number];
    const units = new Uint16Array(words.buffer, characters * 4);
    for (let at = lengths, start = 0; at < characters; start += words[at++]!)
      this.#strings.push(textOf(units.subarray(start, start + words[at]!)));
    for (let at = shapes; at < lengths; ) {
      const count = words[at++]!;
      this.#shapes.push(Array.from(words.subarray(at, (at += count)), (index) => this.#strings[index]!));
    }
  }

  value(): unknown {
    const word = this.words[this.#at++]!;
    const index = word >> 3;
    switch (word & 7) {
      case INTEGER:
        return index;
      case DOUBLE:
        doubleBits[0] = this.words[this.#at++]!;
        doubleBits[1] = this.words[this.#at++]!;
        return double[0];
      case STRING:
        return this.#strings[index];
      case CONSTANT:
        return CONSTANTS[index];
      case NUMBERED:
        return this.meaningOf(index);
      case OTHER:
        return index & 1 ? BigInt(this.#strings[index >> 1]!) : this.#repeated.get(index >> 1);
      case ARRAY: {
        const values: unknown[] = [];
        for (let i = 0; i < index; i++) values.push(this.value());
        return Object.freeze(values);
      }
      default: {
        const holder: Record<string, unknown> = {};
        for (const key of this.#shapes[index]!) {
          const start = this.#at;
          holder[key] = this.value();
          if (this.fields.repeated.has(key) && (this.words[start]! & 7) !== OTHER)
            this.#repeated.set(start, holder[key]);
        }
        return Object.freeze(holder);
      }
    }
  }
}

function textOf(units: Uint16Array): string {
  let text = "";
  for (let at = 0; at < units.length; at += 4096) text += String.fromCharCode(...units.subarray(at, at + 4096));
  return text;
}

/** Throws {@link NotFlat} for data that is not plain. */
export function flatBytes(data: unknown, fields: FlatFields, numberOf: NumberOf): Uint8Array {
  return new FlatWriter(fields, numberOf).bytes(data);
}

/** The data, frozen from the leaves up, so that sealing needs no copy. Undefined for bytes that are damaged. */
export function flatData(bytes: Uint8Array, fields: FlatFields, meaningOf: (number: number) => unknown): unknown {
  if (bytes.length < HEADER_WORDS * 4 || bytes.length % 4 !== 0) return undefined;
  const words = new Int32Array(new Uint8Array(bytes).buffer);
  if (words[0] !== words.length || words[1] !== checksumOf(words)) return undefined;
  return new FlatReader(words, fields, meaningOf).value();
}
