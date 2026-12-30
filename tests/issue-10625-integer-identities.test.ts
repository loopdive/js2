// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describeIntegerLoops, describeNumberPrograms } from "./helpers/integer-programs.js";

const sum = (term: string) => `
  let total = 0;
  for (let i = 0; i < 64; i++) {
    const v = BYTES[i];
    total = (total + (${term})) | 0;
  }
  return total;`;

const LOOPS = {
  "a narrowed dividend": sum("Math.trunc(Math.min(9007199254740991, v) / 3)"),
  "an integer dividend": sum("Math.floor(Math.trunc(v) / 3)"),
  "rounding an integer": sum("Math.ceil(Math.trunc(Math.floor(v)))"),
  "separated bounds on either side": sum("Math.min(9007199254740991, Math.max(-4294967296, v))"),
  "the same bounds in reverse order": sum("Math.max(Math.min(v, 9007199254740991), -4294967296)"),
};

describeIntegerLoops("#10625 redundant integer operations", LOOPS);

describeNumberPrograms("#10625 preserves both argument orders and exceptional values", {
  ...LOOPS,
  "the other operand wins": sum("Math.min(v, -2) + Math.max(v, 300) + Math.min(-3, v) + Math.max(400, v)"),
  "overlapping ranges": sum("Math.min(140, Math.max(20, v))"),
  "a fractional operand": sum("Math.ceil(v / 3) + Math.trunc(-v / 2) + Math.floor(v / 4)"),
  "signed zero": `let x = ZEROS[1]; return (1 / Math.min(x,0) < 0 ? 1 : 0) + (1 / Math.max(0,x) > 0 ? 2 : 0)
     + (1 / Math.ceil(Math.floor(Math.trunc(x))) < 0 ? 4 : 0);`,
  NaN: sum("Math.min(v, 0 / 0) !== v ? 3 : 1"),
  "evaluating both operands": `let x = 0; const y = Math.max(300, x++ & 255); return x + y;`,
});
