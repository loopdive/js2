// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Headers out of the bytes of HPACK (RFC 7541). */
import { textOf } from "./bytes.js";
import { HeaderError } from "./header-error.js";
import { HeaderTable } from "./header-table.js";
import { readHuffman } from "./huffman.js";

const USUAL_TABLE = 4096;
const LARGEST_INTEGER = 0xffffffff;
/** The longest name or value that nghttp2 takes. */
const LONGEST_TEXT = 65536;

export class HeaderReader {
  readonly #table = new HeaderTable(USUAL_TABLE);
  /** The largest table that the other end may use. */
  #allowed = USUAL_TABLE;
  /** Whether the next block has to begin with a new size, as this end allows less than before. */
  #expectsSize = false;
  /** The smallest table that this end has asked for since the last block: the first new size may not be above it. */
  #smallest = Infinity;
  #bytes: Uint8Array = new Uint8Array(0);
  #at = 0;

  get tableSize(): number {
    return this.#table.size;
  }

  setLimit(limit: number): void {
    this.#allowed = limit;
    if (limit >= this.#table.limit) return;
    this.#expectsSize = true;
    this.#smallest = Math.min(this.#smallest, limit);
    this.#table.limit = limit;
  }

  /** Calls `take` with each header; once it answers false the rest only changes the table. */
  read(bytes: Uint8Array, take: (name: string, value: string, isSensitive: boolean) => boolean): void {
    this.#bytes = bytes;
    this.#at = 0;
    let isWanted = true;
    let maySize = true;
    while (this.#at < bytes.length) {
      const first = bytes[this.#at]!;
      if ((first & 0xe0) === 0x20) {
        if (!maySize) throw new HeaderError();
        this.#resize(this.#integer(5));
        continue;
      }
      if (this.#expectsSize) throw new HeaderError();
      maySize = false;
      const isKept = (first & 0x40) !== 0;
      const isSensitive = (first & 0xf0) === 0x10;
      let name: string;
      let value: string;
      if ((first & 0x80) !== 0) ({ name, value } = this.#table.at(this.#integer(7)));
      else {
        const index = this.#integer(isKept ? 6 : 4);
        name = index === 0 ? this.#text() : this.#table.at(index).name;
        value = this.#text();
        if (isKept) this.#table.add({ name, value });
      }
      if (isWanted) isWanted = take(name, value, isSensitive);
    }
  }

  #resize(limit: number): void {
    if (limit > Math.min(this.#allowed, this.#smallest)) throw new HeaderError();
    this.#smallest = Infinity;
    this.#table.limit = limit;
    this.#expectsSize = false;
  }

  #byte(): number {
    if (this.#at === this.#bytes.length) throw new HeaderError();
    return this.#bytes[this.#at++]!;
  }

  #integer(count: number): number {
    const most = (1 << count) - 1;
    let value = this.#byte() & most;
    if (value < most) return value;
    for (let scale = 1; ; scale *= 128) {
      const byte = this.#byte();
      value += (byte & 127) * scale;
      if (value > LARGEST_INTEGER || scale > LARGEST_INTEGER) throw new HeaderError();
      if (byte < 128) return value;
    }
  }

  #text(): string {
    const isHuffman = ((this.#bytes[this.#at] ?? 0) & 0x80) !== 0;
    const size = this.#integer(7);
    const end = this.#at + size;
    if (size > LONGEST_TEXT || end > this.#bytes.length) throw new HeaderError();
    const bytes = this.#bytes.subarray(this.#at, end);
    this.#at = end;
    return isHuffman ? readHuffman(bytes) : textOf(bytes);
  }
}
