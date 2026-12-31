// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Deflates a message and puts it in its container. */
import { adler32 } from "./checksums.js";
import { CHECKS, type Container, DEFLATED, FIRST_CHECK, GZIP_MAGIC } from "./containers.js";
import { Deflater, type DeflateOptions } from "./deflate.js";
import { HUFFMAN_ONLY } from "./options.js";

const UNIX = 3;

const bigEndian = (value: number) => [value >>> 24, value >>> 16, value >>> 8, value];
const littleEndian = (value: number) => bigEndian(value).reverse();

export class Compressor {
  readonly #container: Container;
  readonly #windowBits: number;
  readonly #deflater: Deflater;
  #dictionaryCheck: number | undefined;
  #check: number;
  #length = 0;
  #isBegun = false;

  constructor(container: Container, options: DeflateOptions) {
    this.#container = container;
    this.#windowBits = Math.max(options.windowBits, 9);
    this.#deflater = new Deflater(options);
    this.#check = FIRST_CHECK[container];
  }

  setDictionary(dictionary: Uint8Array): void {
    this.#dictionaryCheck = adler32(1, dictionary);
    this.#deflater.setDictionary(dictionary);
  }

  setParameters(level: number, strategy: number): void {
    this.#deflater.setParameters(level, strategy);
  }

  get level(): number {
    return this.#deflater.level;
  }

  get strategy(): number {
    return this.#deflater.strategy;
  }

  get isFinished(): boolean {
    return this.#deflater.isFinished;
  }

  /** Takes all of `input`; what it makes of it waits in {@link take}. */
  write(input: Uint8Array, flush: number): void {
    if (this.isFinished) return;
    if (!this.#isBegun) this.#deflater.out.bytes(Uint8Array.from(this.#header()));
    this.#isBegun = true;
    this.#check = CHECKS[this.#container](this.#check, input);
    this.#length += input.length;
    this.#deflater.write(input, flush);
    if (this.isFinished) this.#deflater.out.bytes(Uint8Array.from(this.#trailer()));
  }

  /** How many bytes wait. */
  get waiting(): number {
    return this.#deflater.out.size;
  }

  take(target: Uint8Array): number {
    return this.#deflater.out.take(target);
  }

  #header(): number[] {
    const { level, strategy } = this.#deflater;
    const isFastest = strategy >= HUFFMAN_ONLY || level < 2;
    if (this.#container === "gzip")
      return [...GZIP_MAGIC, DEFLATED, 0, ...[0, 0, 0, 0], level === 9 ? 2 : isFastest ? 4 : 0, UNIX];
    if (this.#container === "raw") return [];
    const effort = isFastest ? 0 : level < 6 ? 1 : level === 6 ? 2 : 3;
    const hasDictionary = this.#dictionaryCheck !== undefined;
    const head = ((DEFLATED + ((this.#windowBits - 8) << 4)) << 8) | (effort << 6) | (hasDictionary ? 0x20 : 0);
    const checked = head + 31 - (head % 31);
    return [checked >> 8, checked, ...(hasDictionary ? bigEndian(this.#dictionaryCheck!) : [])];
  }

  #trailer(): number[] {
    if (this.#container === "zlib") return bigEndian(this.#check);
    return this.#container === "gzip" ? [...littleEndian(this.#check), ...littleEndian(this.#length)] : [];
  }
}
