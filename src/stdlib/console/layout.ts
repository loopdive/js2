// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#7172) How node lays out the entries of an object: on one line, in columns or one line each. */
import { textWidth } from "./text.js";

export const LINE = 80;
export const MAX_ENTRIES = 100;
/** An object whose innermost object is fewer levels below stands on one line where it fits. */
const COMPACT_LEVELS = 3;

/** The entries of an array of more than six in columns, or as they are where columns do not suit them. */
export function inColumns(entries: readonly string[], indentation: number, alignRight: boolean): readonly string[] {
  const shown = entries.length > MAX_ENTRIES ? entries.length - 1 : entries.length;
  const widths: number[] = [];
  let total = 0;
  let widest = 0;
  for (let i = 0; i < shown; i++) {
    const width = textWidth(entries[i]!);
    widths[i] = width;
    total += width + 2;
    if (width > widest) widest = width;
  }
  const cell = widest + 2;
  if (cell * 3 + indentation >= LINE || (total / cell <= 5 && widest > 6)) return entries;
  const biased = Math.max(cell - 3 - Math.sqrt(cell - total / entries.length), 1);
  const columns = Math.min(
    Math.round(Math.sqrt(2.5 * biased * shown) / biased),
    Math.floor((LINE - indentation) / cell),
    COMPACT_LEVELS * 4,
    15,
  );
  if (columns <= 1) return entries;
  const columnWidths: number[] = [];
  for (let i = 0; i < columns; i++) {
    let width = 0;
    for (let j = i; j < shown; j += columns) if (widths[j]! > width) width = widths[j]!;
    columnWidths[i] = width + 2;
  }
  const lines: string[] = [];
  for (let i = 0; i < shown; i += columns) {
    const last = Math.min(i + columns, shown) - 1;
    let line = "";
    for (let j = i; j < last; j++) {
      const padding = " ".repeat(columnWidths[j - i]! - 2 - widths[j]!);
      line += alignRight ? `${padding}${entries[j]!}, ` : `${entries[j]!}, ${padding}`;
    }
    lines.push(line + (alignRight ? " ".repeat(columnWidths[last - i]! - 2 - widths[last]!) : "") + entries[last]!);
  }
  if (shown < entries.length) lines.push(entries[shown]!);
  return lines;
}

function fitsLine(entries: readonly string[], used: number, base: string): boolean {
  let length = entries.length + used;
  if (length + entries.length > LINE) return false;
  for (const entry of entries) length += entry.length;
  return length <= LINE && !base.includes("\n");
}

/** What stands around the entries of an object. */
export interface Brackets {
  readonly base: string;
  readonly open: string;
  readonly close: string;
}

/**
 * `lines`, which are the `count` entries of an object or its columns, between its brackets: on one line, or one line
 * each. `levels` says how deep the object nests.
 */
export function bracketed(
  lines: readonly string[],
  count: number,
  { base, open, close }: Brackets,
  indentation: number,
  levels: number,
): string {
  const head = base === "" ? open : `${base} ${open}`;
  if (levels < COMPACT_LEVELS && lines.length === count) {
    const used = count + indentation + open.length + base.length + 10;
    if (fitsLine(lines, used, base)) {
      const joined = lines.join(", ");
      if (!joined.includes("\n")) return `${head} ${joined} ${close}`;
    }
  }
  const margin = `\n${" ".repeat(indentation)}`;
  return `${head}${margin}  ${lines.join(`,${margin}  `)}${margin}${close}`;
}
