/**
 * The layout a C-like core reads: columns of 32-bit words for all functions of a module, one row per function, in one
 * memory. Places inside of a function count from its start. `core/src/lib.rs` and `c/dead_code.c` have the same order.
 */
export const COLUMNS = [
  "flags", // by fixed part
  "part",
  "result",
  "uses",
  "useCount",
  "buffers",
  "bufferCount",
  "next",
  "alloc", // allocation of the instruction, or -1
  "operands",
  "firsts",
  "blockFirst",
  "blockUses",
  "blockUseCount",
  "blockTargets",
  "blockTargetCount",
  "blockSource", // which block of the function as it was read
  "targets",
  "functions",
] as const;
export type Column = (typeof COLUMNS)[number];
export type Columns = Record<Column, Int32Array>;

/** The columns that dead code changes. */
export const CHANGED = [
  "part",
  "next",
  "firsts",
  "blockFirst",
  "blockUses",
  "blockUseCount",
  "blockTargets",
  "blockTargetCount",
  "blockSource",
  "targets",
  "functions",
] as const satisfies readonly Column[];

/** The words of a row of `functions`. */
export const ROW = {
  instrs: 0,
  instrCount: 1,
  operands: 2,
  operandCount: 3,
  firsts: 4,
  firstCount: 5,
  blocks: 6,
  blockCount: 7,
  targets: 8,
  targetCount: 9,
  valueRange: 10,
  changed: 11,
} as const;
export const ROW_WORDS = 12;

/** Words of scratch the core needs for the largest function. */
export function scratchWords(functions: Int32Array): number {
  let most = 0;
  for (let row = 0; row < functions.length; row += ROW_WORDS) {
    const values = functions[row + ROW.valueRange]!;
    const bytes = values + functions[row + ROW.instrCount]! + functions[row + ROW.blockCount]!;
    most = Math.max(
      most,
      2 * values + functions[row + ROW.blockCount]! + functions[row + ROW.targetCount]! + 1 + (bytes >> 2) + 4,
    );
  }
  return most;
}
