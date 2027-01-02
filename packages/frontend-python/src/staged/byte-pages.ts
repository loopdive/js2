// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The heap keeps every prior value for branch rollback. Share untouched pages
 * across single-byte writes instead of retaining a full string per write. */
import { bytes } from "./values.js";

const PAGE = 256;
const ROW = 16;

export class BytePages {
  readonly kind = "bytes";
  private flat?: string;

  private constructor(
    readonly length: number,
    private readonly rows: readonly (readonly string[])[],
  ) {}

  static from(text: string): BytePages {
    const rows: string[][] = [];
    for (let i = 0; i < text.length; i += PAGE) {
      if (i % (PAGE * ROW) === 0) rows.push([]);
      rows[rows.length - 1]!.push(text.slice(i, i + PAGE));
    }
    return new BytePages(text.length, rows);
  }

  get value(): string {
    return (this.flat ??= this.rows.map((row) => row.join("")).join(""));
  }

  withByte(index: number, byte: string): BytePages {
    const page = Math.floor(index / PAGE),
      r = Math.floor(page / ROW),
      c = page % ROW,
      offset = index % PAGE;
    const prev = this.rows[r]![c]!;
    if (prev[offset] === byte) return this;
    const rows = this.rows.slice(),
      row = rows[r]!.slice();
    row[c] = prev.slice(0, offset) + byte + prev.slice(offset + 1);
    rows[r] = row;
    return new BytePages(this.length, rows);
  }
}

export function changedByte(data: ReturnType<typeof bytes>, index: number, byte: string): ReturnType<typeof bytes> {
  if (data instanceof BytePages) return data.withByte(index, byte);
  const text = data.value;
  if (text.length >= PAGE * ROW) return BytePages.from(text).withByte(index, byte);
  return bytes(text.slice(0, index) + byte + text.slice(index + 1));
}
