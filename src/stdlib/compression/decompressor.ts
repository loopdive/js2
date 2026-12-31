// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Takes a message out of its container and inflates it. */
import type { BitReader } from "./bit-reader.js";
import { adler32 } from "./checksums.js";
import { CHECKS, type Container, DEFLATED, FIRST_CHECK, GZIP_MAGIC } from "./containers.js";
import { DataError, DictionaryNeeded } from "./data-error.js";
import { GzipHeader } from "./gzip-header.js";
import { Inflater } from "./inflate.js";

const MAGIC = GZIP_MAGIC[0]! | (GZIP_MAGIC[1]! << 8);
const LARGEST_WINDOW = 15;

/** What is read next. Each answers whether it got on. */
type Step = (bits: BitReader, output: Uint8Array) => boolean;

export class Decompressor {
  /** Undefined until the first bytes tell zlib from gzip. */
  #container: Container | undefined;
  readonly #windowBits: number;
  readonly #dictionary: Uint8Array | undefined;
  #inflater: Inflater | undefined;
  #check = 0;
  #length = 0;
  #written = 0;
  isFinished = false;
  #step: Step;

  /** `windowBits` of 0 are those that the header names, and an undefined `container` is the one that it names. */
  constructor(container: Container | undefined, windowBits: number, dictionary: Uint8Array | undefined) {
    this.#windowBits = windowBits;
    this.#dictionary = dictionary;
    this.#step = (bits) => {
      if (!bits.has(16)) return false;
      this.#open((bits.held & 0xffff) === MAGIC ? "gzip" : "zlib");
      return true;
    };
    if (container) this.#open(container);
  }

  /** Whether another message may follow this one. */
  get isGzip(): boolean {
    return this.#container === "gzip";
  }

  #open(container: Container): void {
    this.#container = container;
    this.#check = FIRST_CHECK[container];
    if (container === "zlib") this.#step = this.#zlibHeader;
    else if (container === "gzip") this.#step = this.#gzipHeader;
    else {
      this.#begin(this.#windowBits);
      if (this.#dictionary) this.#inflater!.setDictionary(this.#dictionary);
    }
  }

  /** Fills `output` as far as the bits go, and says how many bytes it got. */
  read(bits: BitReader, output: Uint8Array): number {
    this.#written = 0;
    while (!this.isFinished && this.#step(bits, output));
    if (this.isFinished) bits.giveBack();
    return this.#written;
  }

  #begin(windowBits: number): void {
    this.#inflater = new Inflater(windowBits);
    this.#step = this.#data;
  }

  readonly #zlibHeader: Step = (bits) => {
    if (!bits.has(16)) return false;
    const [method, flags] = [bits.take(8), bits.take(8)];
    if (((method << 8) | flags) % 31 !== 0) throw new DataError("incorrect header check");
    if ((method & 15) !== DEFLATED) throw new DataError("unknown compression method");
    const windowBits = (method >> 4) + 8;
    if (windowBits > (this.#windowBits || LARGEST_WINDOW)) throw new DataError("invalid window size");
    // As zlib does, which reads data that reaches back farther than its header says.
    this.#begin(this.#windowBits || windowBits);
    if (flags & 0x20) this.#step = this.#number(true, (check) => this.#useDictionary(check));
    return true;
  };

  #useDictionary(check: number): void {
    if (!this.#dictionary) throw new DictionaryNeeded("Missing dictionary");
    if (adler32(1, this.#dictionary) !== check) throw new DictionaryNeeded("Bad dictionary");
    this.#inflater!.setDictionary(this.#dictionary);
    this.#step = this.#data;
  }

  /** Reads 32 bits and hands them to `use`, which says how it goes on. */
  #number(isBigEndian: boolean, use: (value: number) => void): Step {
    const bytes: number[] = [];
    return (bits) => {
      for (; bytes.length < 4; bytes.push(bits.take(8))) if (!bits.has(8)) return false;
      use((isBigEndian ? bytes : bytes.reverse()).reduce((value, byte) => ((value << 8) | byte) >>> 0, 0));
      return true;
    };
  }

  readonly #gzipHeader: Step = (bits) => {
    if (!bits.has(16)) return false;
    if (bits.take(16) !== MAGIC) throw new DataError("incorrect header check");
    const header = new GzipHeader();
    this.#step = (more) => {
      if (!header.read(more)) return false;
      this.#begin(this.#windowBits || LARGEST_WINDOW);
      return true;
    };
    return true;
  };

  readonly #data: Step = (bits, output) => {
    const got = this.#inflater!.read(bits, output);
    this.#check = CHECKS[this.#container!](this.#check, output.subarray(0, got));
    this.#length += got;
    this.#written = got;
    if (!this.#inflater!.isFinished) return false;
    bits.align();
    this.#step = this.#trailer();
    return true;
  };

  #trailer(): Step {
    const end = () => {
      this.isFinished = true;
      return true;
    };
    if (this.#container === "raw") return end;
    const isZlib = this.#container === "zlib";
    return this.#number(isZlib, (check) => {
      if (check !== this.#check) throw new DataError("incorrect data check");
      this.#step = isZlib
        ? end
        : this.#number(false, (length) => {
            if (length !== this.#length >>> 0) throw new DataError("incorrect length check");
            end();
          });
    });
  }
}
