// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11096: a loop that stores an element in an `if` gets the copy for its usual turns, unless a test follows the store. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { agrees } from "./helpers/sealed-programs.js";

/** The body of a loop over `k`, for rows `a[i]` and `b[j]` of which some are short, missing or the same one. */
const BODIES: readonly string[] = [
  "if (a[i][k] + b[j][k] < a[j][k]) a[j][k] = a[i][k] + b[j][k];",
  "if (a[i][k] > 2) a[i][k] = b[j][k]; else b[j][k] = a[i][k] + 0.5;",
  "if (a[i][k] > b[j][k]) a[j][k] = a[i][k]; else a[j][k] = a[i][k + 1];",
  "if (a[i][k] > 1) { if (b[j][k] > 1) a[i][k] = -1; else t += a[i][k]; } t++;",
  "if (k % 2) { a[i][k] = 1; t += b[j][k]; }",
  "if (k % 2) a[i][k] = 1; t += b[j][k];",
  "if (k % 2) a[i][k] = t; b[j][k] = a[i][k];",
  "if (k % 2) a[i][k] = 9; if (a[i][k] > 2) b[j][k] = a[i][k + 1];",
  "if (k % 2) { t += 1; a[i][k] = t; t *= 2; } else t -= 3;",
  "b[j][k] = t; if (a[i][k] > 1) a[i][k] = b[j][k];",
  "if (a[i][k] > 1) { a[i][k] = 0; break; } t += k;",
  "if (a[i][k] > 1) { a[i][k] = 0; continue; } t += k;",
  "const old = a[i][k]; if (old > b[j][k]) { a[i][k] = b[j][k]; b[j][k] = old; }",
  "if (k % 2) a[i] = b[j]; else a[i][k] = 4;",
];
const SETUP = `
function Table(n) { this.rows = []; for (let y = 0; y < 3; y++) { const r = []; for (let x = 0; x < n - y; x++) r.push((x * y + x * 2) % 5); this.rows.push(r); } this.rows[4] = [7]; }
const shown = (a) => { let s = ""; for (let y = 0; y < a.length; y++) s += (a[y] ? a[y].join() : "-") + ";"; return s; };`;

describe("#11096 stores in arms", { timeout: 120_000 }, () => {
  it("answers what the JS engine does", async () => {
    const functions = BODIES.map(
      (body, f) => `function f${f}(a, b, i, j, n) { let t = 0; for (let k = 0; k < n; k++) { ${body} } return t; }
function calls${f}() {
  const all = [];
  for (const i of [0, 2, 3, 4]) for (const j of [0, 1]) for (const n of [0, 3, 6]) for (const same of [false, true]) {
    const a = new Table(5).rows; const b = same ? a : new Table(6).rows; let t;
    try { t = f${f}(a, b, i, j, n); } catch (e) { t = e instanceof TypeError ? "TypeError" : e; }
    all.push(t + "|" + shown(a) + "|" + shown(b));
  }
  return all.join();
}`,
    );
    await agrees(`${SETUP}${functions.join("\n")}
      function test() { return [${BODIES.map((_, f) => `calls${f}()`).join()}].join("\\n"); }`);
  });

  const lower = "for (let k = 0; k < n; k++) if (a[i][k] + 1 < a[0][k]) a[0][k] = a[i][k] + 1;";
  const both = "let k = n; while (--k >= 0) { const r = a[i]; if (r[k] > 1) { r[k] = 0; } else { a[0][k] = 2; } }";
  const named = "for (let k = 0; k < n; k++) { const v = a[i][k]; if (v < 3) { a[i][k] = 3; } }";
  const others = "for (let k = 0; k < n; k++) { if (a[i][k] > 2) a[0][k] = a[i][k]; else a[0][k] = a[i][k + 1]; }";
  it.each([lower, both, named, others])("has a copy that reads the rows in front: %s", (loop) => {
    const source = `${SETUP} function change(a, i, n) { ${loop} }
      export function start() { const a = new Table(5).rows; change(a, 1, 3); return shown(a); }`;
    const ir = annotateIr("main.js", source);
    const copy = ir.slice(ir.indexOf("while.loop", ir.indexOf("function change")));
    expect(copy.slice(0, copy.indexOf("vec.set"))).not.toContain("memory=vector references");
  });
});
