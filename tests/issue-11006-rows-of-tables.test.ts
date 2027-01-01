// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11006: a loop along a row of a table looks up the row once, unless a turn may find another one there. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { agrees } from "./helpers/sealed-programs.js";

const TABLE = `
function Table() { this.rows = []; for (let y = 0; y < 3; y++) { const r = []; for (let x = 0; x < 5 - y; x++) r.push(x * y + x); this.rows.push(r); } this.rows[4] = [7]; }
const limits = [2, 9, 1];`;
const along = (loop: string, name: string): string => `function ${name}(a, i, n) { let t = 0; ${loop} return t; }`;

/** Calls `name` for each row: one of five elements, shorter ones, a hole, one element, and none at all. */
const callsOf = (name: string): string => `
function calls_${name}() {
  const all = [];
  for (const i of [0, 1, 2, 3, 4, 5, -1, 0.5]) for (const n of [0, 1, 3, 6]) {
    const a = new Table().rows; let t;
    try { t = ${name}(a, i, n); } catch (e) { t = e instanceof TypeError ? "TypeError" : e; }
    all.push(t + "|" + a.length + "|" + (a[0] && a[0].length));
  }
  return "${name} " + all.join();
}`;

const LOOPS: Readonly<Record<string, string>> = {
  stays: "for (let k = 0; k < n; k++) t += a[i][k] === undefined ? 1 : a[i][k];",
  storedElement: "for (let k = 0; k < n; k++) { t += a[i].length; a[i] = a[(i + 1) % 3]; }",
  popped: "for (let k = 0; k < n; k++) { t += a[i].length; a.pop(); }",
  shortened: "for (let k = 0; k < n; k++) { t += a[i].length; a.length = 1; }",
  otherTable: "for (let k = 0; k < n; k++) { t += a[i].length; a = new Table().rows; a.pop(); }",
  guarded: "for (let k = 0; k < n; k++) { if (i >= limits[k]) throw t; t += a[i].length; }",
  guardedTogether:
    "for (let k = 0; k < 6; k++) { const r = a[i]; if (k > n || r === undefined) break; t += r.length; }",
  guardedOtherwise: "for (let k = 0; k < 6; k++) { const r = a[i]; if (!r || k > n) break; t += r.length; }",
  guardedBefore: "const r = a[i]; for (let k = 0; k < 6; k++) { if (k > n || r === undefined) break; t += r.length; }",
  skipped: "for (let k = 0; k < n; k++) { if (k < 3) continue; t += a[i].length; }",
};

describe("#11006 rows of tables", { timeout: 120_000 }, () => {
  it("answers what the JS engine does", async () => {
    const names = Object.keys(LOOPS);
    const functions = names.map((name) => along(LOOPS[name]!, name) + callsOf(name));
    await agrees(`${TABLE}${functions.join("\n")}
      function test() { return [${names.map((name) => `calls_${name}()`).join()}].join("\\n"); }`);
  });

  it("looks up the row once", () => {
    const source = `${TABLE}${along("for (let k = 0; k < n; k++) t += a[i][k];", "sum")}
      export function start() { return sum(new Table().rows, 1, 3); }`;
    const ir = annotateIr("main.js", source);
    // The first loop is the copy for the usual turns.
    const copy = ir.slice(ir.indexOf("while.loop", ir.indexOf("function sum")));
    const turn = copy.slice(0, copy.indexOf("f64.add"));
    expect(turn.match(/vec\.get/g)).toHaveLength(1);
    expect(turn).not.toMatch(/coerce|class\.get|vec\.len|is_null/);
  });
});
