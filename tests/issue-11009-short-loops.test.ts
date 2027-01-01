// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #11009: the turns of a loop with four of them at most are written out. */
import { describe, expect, it } from "vitest";
import { annotateIr } from "../scripts/annotate-ir.mts";
import { agrees } from "./helpers/sealed-programs.js";

/** Bodies of `f(a, n)`, where `a` is [3, 1, 4, 1, 5]. */
const WRITTEN_OUT: Readonly<Record<string, string>> = {
  steps: "let t = 0; for (let i = -2; i <= 3; i += 2) t = t * 10 + i; return t;",
  oneTurn: "let t = 0; for (let i = 3; i < 4; i++) t += a[i] * n; return t;",
  sharesWithTest: "let s = 0; for (let i = 0; i < 3; i++) s = s * 3 + i * 2; return s + n;",
  choices:
    "let t = n; for (let i = 0; i < 4; i++) switch (i) { case 0: t += 5; break; case 2: t *= 3; default: t -= 1; } return t;",
  elements: "for (let i = 0; i < 4; i++) a[i] = a[i + 1] + n; return a.join();",
  arms: "let t = 0; for (let i = -1; i <= 1; i++) if (i || n > 2) t += a[i + 1]; return t;",
  goesOn: "let t = 0; for (let i = 0; i < 4; i++) { if (a[i] === 1) continue; t = t * 7 + a[i]; } return t;",
  variableBehind: "let i; var t = 0; for (i = 0; i < 3; i++) t += n; return i * 100 + t;",
  objects:
    "const all = []; for (let i = 0; i < 3; i++) all.push({ i, n }); all[0].i = 9; return all.map((o) => o.i + o.n).join();",
  functions: "const all = []; for (let i = 0; i < 3; i++) all.push(() => i * n); return all.map((g) => g()).join();",
  inner: "let t = 0; for (let y = 0; y < 9; y++) for (let x = 0; x < 3; x++) t = (t * 3 + a[x] * y) % 997; return t;",
};
const KEPT: Readonly<Record<string, string>> = {
  ends: "let t = 0; for (let i = 0; i < 4; i++) { if (a[i] > n) break; t += a[i]; } return t;",
  returns: "for (let i = 0; i < 4; i++) if (a[i] > n) return i; return -1;",
  leavesOuter:
    "let t = 0; all: for (let y = 0; y < 9; y++) for (let x = 0; x < 3; x++) { if (y * x > n) break all; if (x > y) continue all; t += a[x]; } return t;",
  noTurn: "let t = 0; for (let i = 3; i < 3; i++) t += a[i]; return t;",
  ownSteps: "let t = 0; for (let i = 0; i < 4; i++) { t += a[i]; if (t > n) i++; } return t;",
  many: "let t = 0; for (let i = 0; i < 5; i++) t += a[i]; return t;",
};
const functionsOf = (bodies: Readonly<Record<string, string>>): string =>
  Object.entries(bodies)
    .map(([name, body]) => `function ${name}(a, n) { ${body} }`)
    .join("\n");

describe("#11009 short loops", { timeout: 120_000 }, () => {
  it("answer what the JS engine does", async () => {
    const all = { ...WRITTEN_OUT, ...KEPT };
    await agrees(`function Box(list) { this.list = list; }
      ${functionsOf(all)}
      function test() { return [${Object.keys(all)
        .flatMap((name) => [0, 2, 3, 7].map((n) => `${name}(new Box([3, 1, 4, 1, 5]).list, ${n})`))
        .join()}].join("|"); }`);
  });

  it("keep a loop that is long or may end early", () => {
    const loopsIn = (body: string): number =>
      annotateIr("main.js", `export function f(n) { const a = [3, 1, 4, 1, 5]; ${body} }`).match(/(for|while)\.loop/g)
        ?.length ?? 0;
    expect(loopsIn(WRITTEN_OUT.steps!)).toBe(0);
    expect(loopsIn(WRITTEN_OUT.arms!)).toBe(0);
    expect(loopsIn(WRITTEN_OUT.inner!)).toBe(1);
    expect(loopsIn(KEPT.ends!)).toBeGreaterThan(0);
    expect(loopsIn(KEPT.many!)).toBeGreaterThan(0);
  });
});
