// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Headers into the bytes of HPACK (RFC 7541), with the choices of nghttp2. */
import { ByteWriter } from "./bytes.js";
import { HeaderTable, sizeOf } from "./header-table.js";
import { huffmanSize, writeHuffman } from "./huffman.js";

export interface OutgoingHeader {
  readonly name: string;
  readonly value: string;
  /** Whether no one on the way may remember it. */
  readonly isSensitive: boolean;
}

/** The most that the table of this end takes, whatever the other end allows. */
const LARGEST_TABLE = 4096;
/** Those whose values seldom come again. */
const PASSING = new Set([
  ":path",
  "age",
  "content-length",
  "etag",
  "if-modified-since",
  "if-none-match",
  "location",
  "set-cookie",
]);
const SHORT_COOKIE = 20;

const isSecret = ({ name, value, isSensitive }: OutgoingHeader): boolean =>
  isSensitive || name === "authorization" || (name === "cookie" && value.length < SHORT_COOKIE);

export class HeaderWriter {
  readonly #table = new HeaderTable(LARGEST_TABLE);
  readonly #largest: number;
  /** The smallest limit since the last block, where the other end has to hear of a new one. */
  #smallest: number | undefined;

  constructor(largest: number = LARGEST_TABLE) {
    this.#largest = largest;
    if (largest < LARGEST_TABLE) this.setLimit(largest);
  }

  get tableSize(): number {
    return this.#table.size;
  }

  /** The other end allows a table of that size. */
  setLimit(limit: number): void {
    this.#table.limit = Math.min(limit, this.#largest);
    this.#smallest = Math.min(this.#smallest ?? Infinity, this.#table.limit);
  }

  write(headers: readonly OutgoingHeader[]): Uint8Array {
    const output = new ByteWriter();
    if (this.#smallest !== undefined) {
      const { limit } = this.#table;
      if (this.#smallest < limit) this.#integer(output, 0x20, 5, this.#smallest);
      this.#integer(output, 0x20, 5, limit);
      this.#smallest = undefined;
    }
    for (const header of headers) this.#header(output, header);
    return output.take();
  }

  #header(output: ByteWriter, header: OutgoingHeader) {
    const { name, value } = header;
    const table = this.#table;
    const mayNotBeKept = isSecret(header);
    const known = table.find(name, value);
    if (known > 0 && !mayNotBeKept) return this.#integer(output, 0x80, 7, known);
    const named = Math.abs(known);
    if (mayNotBeKept) this.#integer(output, 0x10, 4, named);
    else if (PASSING.has(name) || sizeOf(name, value) > (table.limit * 3) / 4) this.#integer(output, 0, 4, named);
    else {
      this.#integer(output, 0x40, 6, named);
      table.add(header);
    }
    if (named === 0) this.#text(output, name);
    this.#text(output, value);
  }

  /** `value` in the last `count` bits of a byte that begins with `start`, and in more bytes where they are too few. */
  #integer(output: ByteWriter, start: number, count: number, value: number) {
    const most = (1 << count) - 1;
    if (value < most) return output.byte(start | value);
    output.byte(start | most);
    let rest = value - most;
    for (; rest >= 128; rest = Math.floor(rest / 128)) output.byte((rest % 128) | 128);
    output.byte(rest);
  }

  #text(output: ByteWriter, text: string): void {
    const size = huffmanSize(text);
    if (size < text.length) {
      this.#integer(output, 0x80, 7, size);
      writeHuffman(text, output);
    } else {
      this.#integer(output, 0, 7, text.length);
      output.text(text);
    }
  }
}
