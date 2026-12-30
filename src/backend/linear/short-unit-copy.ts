// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { Instr } from "../../wasm/model/instructions.js";
import { get, i32, op, set, when } from "./emit.js";
import { load, store } from "./record-layout.js";

/** A range of N to 2N units is covered by its first and last N units.
 * Load both words before either store so shifts in either direction and
 * overlapping end words have memory.copy semantics. */
function ends(to: number, from: number, count: number, units: 2 | 4): Instr[] {
  const field = { storage: units === 4 ? "i64" : "i32", offset: 0 } as const;
  const last = (base: number) => [
    get(base),
    get(count),
    i32(units),
    op("i32.sub"),
    i32(2),
    op("i32.mul"),
    op("i32.add"),
  ];
  return [
    get(to),
    get(from),
    ...load(field),
    ...last(to),
    ...last(from),
    ...load(field),
    ...store(field),
    ...store(field),
  ];
}

/** [to, from] -> []. Both i16 ranges have passed their bounds checks.
 * Reuse the two start parameters as addresses. */
export function copyUnits(dest: number, start: number, count: number): Instr[] {
  const unit = { storage: "i16", offset: 0 } as const;
  const one = [get(count), when([get(dest), get(start), ...load(unit), ...store(unit)])];
  const pair = [get(count), i32(2), op("i32.ge_u"), when(ends(dest, start, count, 2), one)];
  const short = [get(count), i32(4), op("i32.ge_u"), when(ends(dest, start, count, 4), pair)];
  return [
    set(start),
    set(dest),
    get(count),
    i32(8),
    op("i32.le_u"),
    when(short, [get(dest), get(start), get(count), i32(2), op("i32.mul"), op("memory.copy")]),
  ];
}
