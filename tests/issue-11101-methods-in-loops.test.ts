// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11101: a small function that a loop calls for the elements of an array is copied into the loop. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { agrees } from "./helpers/sealed-programs.js";

/** Each reads and writes elements with functions whose names start with `cell`. */
const PROGRAMS: Readonly<Record<string, string>> = {
  "methods for a table": `
    class Board {
      constructor(n) { this.rows = []; for (let y = 0; y < n; y++) { const row = []; for (let x = 0; x < n; x++) row.push((y * 3 + x * 5) % 3); this.rows.push(row); } }
      cellAt(y, x) { return this.rows[y][x]; }
      cellPut(y, x, v) { this.rows[y][x] = v; }
    }
    function work(a, b, n) { for (let y = 1; y < n - 1; y++) for (let x = 1; x < n - 1; x++) b.cellPut(y, x, a.cellAt(y - 1, x) + a.cellAt(y + 1, x) + a.cellAt(y, x - 1)); }
    function start() { const a = new Board(20), b = new Board(20); work(a, b, 20); let s = 0; for (let y = 0; y < 20; y++) for (let x = 0; x < 20; x++) s = s * 3 % 1009 + b.cellAt(y, x); return s; }`,
  "methods for a flat array": `
    class Matrix {
      constructor(w, h) { this.w = w; this.d = []; for (let i = 0; i < w * h; i++) this.d.push(i % 7); }
      cellAt(y, x) { return this.d[y * this.w + x]; }
    }
    function work(a, b, n) { let s = 0; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) for (let k = 0; k < n; k++) s += a.cellAt(y, k) * b.cellAt(k, x); return s; }
    function start() { return work(new Matrix(15, 15), new Matrix(15, 16), 15); }`,
  "functions for a table": `
    function cellAt(m, y, x) { return m[y][x]; }
    function work(m, n) { let s = 0; for (let y = 0; y < n; y++) for (let x = 1; x < n; x++) s += cellAt(m, y, x) * cellAt(m, y, x - 1); return s; }
    function start() { const m = []; for (let y = 0; y < 20; y++) { m.push([]); for (let x = 0; x < 20; x++) m[y].push(y * x + 0.5); } return work(m, 20); }`,
  "a method that asks for the edges": `
    class Area {
      constructor(n) { this.n = n; this.rows = []; for (let y = 0; y < n; y++) { const row = []; for (let x = 0; x < n; x++) row.push(y * x % 4); this.rows.push(row); } }
      cellAt(y, x) { if (y < 0 || x < 0 || y >= this.n || x >= this.n) return 0; return this.rows[y][x]; }
    }
    function work(a, n) { let s = 0; for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) s += a.cellAt(y - 1, x) + a.cellAt(y, x + 1); return s; }
    function start() { return work(new Area(20), 20); }`,
};

/** What can go wrong in a copy: a row or an element that is missing, a field that changes, an error in the middle. */
const ACCESSES = `
  class Table {
    constructor(n) { this.rows = []; this.reads = 0; for (let y = 0; y < n; y++) { const row = []; for (let x = 0; x < n - y; x++) row.push(y * x - 1); this.rows.push(row); } }
    at(y, x) { return this.rows[y][x]; }
    put(y, x, v) { this.rows[y][x] = v; }
    counted(y, x) { this.reads++; return this.rows[y][x]; }
    swap(y) { const row = this.rows[y]; this.rows[y] = this.rows[0]; this.rows[0] = row; }
  }
  function attempt(f) { const t = new Table(5); let r; try { r = f(t); } catch (e) { r = e instanceof TypeError ? "TypeError" : "other"; } return r + "|" + t.reads + "|" + t.rows.map((row) => row.join()).join(";"); }
  function test() {
    return [
      attempt((t) => { let s = 0; for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) s += t.at(y, x); return s; }),
      attempt((t) => { let s = 0; for (let y = 0; y < 7; y++) for (let x = 0; x < 2; x++) s = s + "" + t.at(y, x); return s; }),
      attempt((t) => { for (let y = 0; y < 6; y++) for (let x = 0; x < 6; x++) t.put(y, x, y - x); return 0; }),
      attempt((t) => { let s = 0; for (let y = 0; y < 4; y++) for (let x = 0; x < 2; x++) { s = s * 3 + t.counted(y, x); t.swap(x + 1); } return s; }),
      attempt((t) => { for (let x = 0; x < 4; x++) t.put(x, 0, t.at(0, x) / 2 + t.at(x % 2, 0)); return t.at(1, 9); }),
      attempt((t) => { let s = 0; for (let y = -1; y < 4; y++) s += t.counted(y, 1); return s; }),
      attempt((t) => { for (let k = 0; k < 9; k++) { t.put(k % 3, k, -0); t.put(k % 2, 1, 2 ** 40 * k); } return Object.is(t.at(1, 1), -0); }),
    ].join("\\n");
  }`;

describe("#11101 small functions in loops", { timeout: 120_000 }, () => {
  it.each(Object.keys(PROGRAMS))("has no call left in the loop: %s", async (name) => {
    await agrees(`${PROGRAMS[name]} function test() { return start(); }`);
    const ir = annotateIr("main.js", `${PROGRAMS[name]} export { start };`);
    expect(ir).toContain("vec.get");
    // `Board_cellPut__of_call_0` is the method with typed parameters that the loops call.
    expect(ir.match(/call @\w*cell\w*__(of_call|body)_\w+/g)).toBeNull();
  });

  it("answers what the JS engine does", () => agrees(ACCESSES));
});
