// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11117: the copy of a loop for its usual turns leaves by itself, unless a store of the turn waits behind it. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { agrees } from "./helpers/sealed-programs.js";

/** What a turn does with `r` and `s`, two rows of which some are short, and with `p` and `q` of the function. */
const TURNS: readonly string[] = [
  "if (r[i] === v) return i;",
  "if (r[i] !== s[i]) return r[i] - s[i];",
  "if (r[i] === v) { p = i; break; }",
  "q += r[i]; if (q > v) { p = q; break; }",
  "const w = r[i]; if (w > v) return w + i;",
  "let w = r[i]; if (s[i] > 2) w = -w; if (w > v) return w; p = w;",
  "let w = r[i]; if (s[i] > 2) w = -w; if (w > v) { q = w; break; }",
  "if (r[i] > v) break outer;",
  "if (r[i] > v) { q += 10; continue outer; }",
  "if (r[i] === v) return s[i + 1];",
  "if (r[i] === v) throw new RangeError('' + i);",
  "s[i] = r[i]; if (r[i] > v) return s[i];",
  "if (r[i] > v) { s[i] = -1; return i; }",
  "if (r[i] > v) return [r[i], i].join();",
  "if (r[i] > v) { if (i < 2) continue; return i; }",
  "if (r[i] > v) { q++; if (q < 2) continue; break; }",
  "if (r[i] > v) { if (i > 1) break; return 'b' + i; }",
  "if (r[i] > v) return [() => i + v].map((g) => g())[0];",
  "if (r[i] > v) { const g = (z) => z + i; return g(1); }",
  "if (r[i] > v) { if (i >= 9) return 'a' + i; return 'b'; }",
  "if (r[i] > v) return { at: i, v }.at;",
  "if (r[i] > v) { let n = 0; for (let j = 0; j < i; j++) { if (r[j] === 1) continue; if (r[j] === 4) break; n += r[j]; } return n; }",
  "if (r[i] < v) continue; if (s[i] === v) return i; q++;",
];

describe("#11117 search loops", { timeout: 120_000 }, () => {
  it("answer what the JS engine does", async () => {
    const functions = TURNS.map(
      (turn, f) => `function f${f}(r, s, v) {
  let p = -1, q = 0;
  outer: for (let k = 0; k < 2; k++) { for (let i = 0; i < r.length; i++) { ${turn} } q++; }
  return p + ":" + q;
}`,
    );
    await agrees(`${functions.join("\n")}
      function test() {
        const all = [];
        const calls = [${TURNS.map((_, f) => `f${f}`).join()}];
        for (const f of calls) for (let v = 0; v < 6; v++) for (let n = 0; n < 3; n++) {
          const rows = [[3, 1, 4, 1, 5], [2, 7, 1, 8], [0.5, NaN, -0]]; rows[1].push(2);
          let t; try { t = f(rows[n], rows[1], v); } catch (e) { t = e.name + e.message; }
          all.push(t + "|" + rows[n].join() + "|" + rows[1].join());
        }
        return all.join("\\n");
      }`);
  });

  const copyOf = (turn: string): string => {
    const ir = annotateIr(
      "main.js",
      `function find(t, j, v) { for (let i = 0; i < 4; i++) { ${turn} } return -1; }
      export function start() { const t = [[3, 1, 4, 5], [2, 7, 1, 8]]; t.push([0, 1]); t[1].push(4); return find(t, 0, 4) + find(t, 2, 5); }`,
    );
    const from = ir.indexOf("while.loop", ir.indexOf("function find"));
    expect(from).toBeGreaterThan(0);
    return ir.slice(from, ir.indexOf("for.loop", from));
  };
  it("return from the copy", () => {
    expect(copyOf("if (t[j][i] === v) return i;")).toContain("early.return");
  });
  it("leave it where a store waits", () => {
    expect(copyOf("t[j][i] = 2; if (v === i) return i;")).not.toContain("early.return");
  });
});
