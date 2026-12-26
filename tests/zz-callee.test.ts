import { expect, it } from "vitest";
import { engineAnswerOf, POINT, run } from "./helpers/sealed-programs.js";
it.each([
  "let n = 0; const A = () => { n++; return Array; }; const a = A().from({ length: 2 }, (_, i) => i); return n + '' + a[1];",
  "let n = 0; const a = (n++, Array).from({ length: 2 }, (_, i) => i); return n + '' + a[1];",
  "let n = 0; const a = new (n++, Array)(3); a[0] = 1; return n + '' + a[0];",
  "const g = () => { const a = A.from({ length: 2 }, (_, i) => i); return a[1]; }; let r; try { r = g(); } catch (e) { r = 'E'; } const A = Array; return r;",
  "const g = () => { const a = new A(3); a[0] = 1; return a[0]; }; let r; try { r = g(); } catch (e) { r = 'E'; } const A = Array; return r;",
  "let n = 0; const a = [1, 2]; const o = { get b() { n++; return a; } }; return o.b.map((x) => x)[1] + '' + n;",
])("%s", { timeout: 100000 }, async (body) => {
  const s = `${POINT} const p = new P(1, 2); function test() { return p.who() + (() => { ${body} })(); }`;
  expect((await run(s)).answer).toBe(engineAnswerOf(s));
});
