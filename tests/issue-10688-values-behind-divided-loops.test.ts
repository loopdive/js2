// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10688: code behind a loop has what the loop computed, also when other threads have run its passes. */
import { describeDivision } from "./helpers/threaded-programs.js";

const COMMON = `
  const N = 32000;
  const lengths = new Float64Array([N, 9]);
  const sum = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s = s * 0.9 + a[i]; return s; };
  class Row { constructor(n) { this.cells = new Float64Array(n); } }
  function fill(row) { for (let i = 0; i < row.cells.length; i++) row.cells[i] = i % 7; return row.cells.length; }
  function fillSome(row, a) { let n = 0; for (let i = 0; i < (row ? row.cells.length : 6); i++) { a[i] = i % 5; n = row ? row.cells.length : 6; } return n; }
  const squares = new Float64Array(N * 4);`;

describeDivision(
  "#10688 what code behind a divided loop reads",
  COMMON,
  {
    "the length that bounded the loop":
      "const a = new Float64Array(lengths[0]); for (let i = 0; i < a.length; i++) a[i] = i % 7; return a.length + sum(a);",
    "the length in two branches behind the loop":
      "const a = new Float64Array(lengths[0]); for (let i = 0; i < a.length; i++) a[i] = i % 7; if (sum(a) > 4) return a.length * 2; return a.length;",
    "a product that no pass changes":
      "const a = new Float64Array(N), w = lengths[1]; for (let i = 0; i < N; i++) a[i] = w * w * 3 + i; return w * w * 3 + sum(a);",
    "the length of an array in an object": "const row = new Row(lengths[0]); return fill(row) + sum(row.cells);",
  },
  {
    // The length is that of another array when the object is missing, so the loop stays whole.
    "a length behind a choice":
      "return fillSome(new Row(lengths[0]), squares) + fillSome(undefined, squares) + sum(squares);",
  },
);
