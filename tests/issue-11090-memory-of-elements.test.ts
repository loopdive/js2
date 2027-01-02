// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11090: the store of a number into a row leaves the rows of the table where they are; the store of a row does not. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { agrees } from "./helpers/sealed-programs.js";

/** Each works on `a`, rows of 5, 4 and 3 numbers, a hole and a row of one. */
const LOOPS: readonly string[] = [
  "for (let k = 0; k < n; k++) a[i][k] += a[1][k];",
  "for (let k = 0; k < n; k++) { a[i][k] = k / 2; a[0][k] -= a[i][k]; }",
  "for (let k = 0; k < n; k++) { a[i][k] = k; a[i] = a[(i + 1) % 3]; }",
  "for (let k = 0; k < n; k++) { a[i][k] = 7; a[(k + i) % 3] = [k, k + 1]; }",
  "for (let k = 0; k < n; k++) { a[i][a[i].length] = k; t += a[i].length; }",
  "for (let k = 0; k < n; k++) { a[i].push(k); t += a[i][k]; }",
  "for (let k = 0; k < n; k++) { a[i][k] = a[k] ? a[k].length : -1; if (k === 2) a.pop(); }",
  "for (let k = 0; k < n; k++) { a[i][k + 1] = a[i][k] * 0.5; t += a[i][k + 1]; }",
  "const r = a[i]; for (let k = 0; k < n; k++) { r[k] = k; a[k % 2] = r; t += a[0][k] + a[1].length; }",
  "const m = [1, a[1], 3]; for (let k = 0; k < n; k++) { m[k % 3] = k; t += m[1] === a[1] ? 1 : m[1]; }",
];
const TABLE = `
function Table() { this.rows = []; for (let y = 0; y < 3; y++) { const r = []; for (let x = 0; x < 5 - y; x++) r.push(x * y + x); this.rows.push(r); } this.rows[4] = [7]; }
const shown = (a) => { let s = ""; for (let y = 0; y < a.length; y++) s += (a[y] ? a[y].join() : "-") + ";"; return s; };`;

describe("#11090 elements in memory", { timeout: 120_000 }, () => {
  it("answers what the JS engine does", async () => {
    const functions = LOOPS.map(
      (loop, f) => `function f${f}(a, i, n) { let t = 0; ${loop} return t; }
function calls${f}() {
  const all = [];
  for (const i of [0, 1, 2, 3, 4]) for (const n of [0, 1, 3, 6]) {
    const a = new Table().rows; let t;
    try { t = f${f}(a, i, n); } catch (e) { t = e instanceof TypeError ? "TypeError" : e; }
    all.push(t + "|" + shown(a));
  }
  return all.join();
}`,
    );
    await agrees(`${TABLE}${functions.join("\n")}
      function test() { return [${LOOPS.map((_, f) => `calls${f}()`).join()}].join("\\n"); }`);
  });

  const counted = "for (let k = 0; k < n; k++) a[i][k] = a[0][k] + 1;";
  const down = "let k = n; while (--k >= 0) { const from = a[0]; a[i][k] = from[k] + 1; }";
  const named = "const to = i; let k = 0; do { const row = a[to]; row[k] = 1 + a[0][k]; k += 1; } while (k < n);";
  it.each([counted, down, named])("reads the rows in front of a loop that stores numbers: %s", (loop) => {
    const source = `${TABLE} function add(a, i, n) { ${loop} }
      export function start() { const a = new Table().rows; add(a, 1, 3); return shown(a); }`;
    const ir = annotateIr("main.js", source);
    // The first loop is the copy for the usual turns.
    const copy = ir.slice(ir.indexOf("while.loop", ir.indexOf("function add")));
    const turn = copy.slice(0, copy.indexOf("vec.set"));
    expect(turn).not.toContain("memory=vector references");
  });
});
