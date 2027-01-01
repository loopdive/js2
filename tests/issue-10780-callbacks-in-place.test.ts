// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10780: a function literal that a method of a proven array calls takes the place of its calls. */
import { describe, expect, it } from "vitest";
import { describeArrays, type Program, SHOW, TARGETS } from "./helpers/array-programs.js";
import { engineAnswerOf, run } from "./helpers/sealed-programs.js";

const PROGRAMS: readonly Program[] = [
  [
    "names of the function around",
    "const a = [1, 2, 3]; let n = 1; var m = 0; a.forEach((x) => { n = n * 2 + x; m += n; }); const f = () => n + m; a.forEach((x) => { n -= x; }); return n + ',' + m + ',' + f();",
    ["[1, 2, 3]"],
  ],
  [
    "names of its own",
    "const a = [1, 2, 3]; let x = 10, t = 5; const s = a.map((x, t) => { const y = x * t; var z = y + 1; { let y = z; z = y + x; } return z; }); a.forEach((y) => { let x = y; x++; t += x; }); return all(s) + x + ',' + t;",
    ["[1, 2, 3]", "a.map((x, t) => { const y = x * t; var z = y + 1; { let y = z; z = y + x; } return z; })"],
  ],
  [
    "a variable that starts anew each time",
    "const a = [1, 2, 3]; let s = ''; a.forEach((x) => { var y; let z; s += show(y) + show(z); y = x; z = x; s += y + z; }); return s;",
    ["[1, 2, 3]"],
  ],
  [
    "ways out",
    "const a = [1, 2, 3, 4]; const f = (k) => a.map((x) => { for (let i = 0; i < 3; i++) { if (i === x) return i * 10; if (x === k) break; } if (x === 4) return; try { if (x === 3) return 'c'; } finally { k++; } return -x; }); return all(f(1)) + all(f(9));",
    [
      "[1, 2, 3, 4]",
      "a.map((x) => { for (let i = 0; i < 3; i++) { if (i === x) return i * 10; if (x === k) break; } if (x === 4) return; try { if (x === 3) return 'c'; } finally { k++; } return -x; })",
    ],
  ],
  [
    "functions without an answer",
    "const a = [1, 2, 3]; return all(a.map((x) => { x + 1; })) + a.filter((x) => { x > 1; }).length + a.some(() => {}) + a.every(() => {}) + show(a.find(() => {})) + show(a.reduce(() => {}, 1)) + show(a.reduce((s, x) => { if (x < 3) return x; }));",
    ["[1, 2, 3]", "a.filter((x) => { x > 1; })", "a.map((x) => { x + 1; })"],
  ],
  [
    "answers of several kinds",
    "const a = [1, 2, 3]; return all(a.map((x) => x > 2 ? 'three' : x > 1 ? null : x)) + all(a.map((x) => x > 1 ? x : undefined)) + show(a.reduce((s, x) => x > 2 ? s : s + ':' + x, 0)) + show(a.reduce((s, x) => x > 2 ? null : x, 0)) + show(a.reduce((s, x) => x > 2 ? NaN : -0, 0));",
    ["[1, 2, 3]"],
  ],
  [
    "instances",
    "const a = [new P(1, 2), new P(3, 4)]; a.push(new P(5, 6)); const b = a.map((q) => new P(q.y, q.x)); const m = a.reduce((s, q) => q.x > s.x ? q : s); const n = a.reduce((s, q) => q.x > 3 ? q : s, null); let t = 0; a.forEach((q) => { t += q.add(q).x; q.x = 0; }); return b[1].x + ',' + m.y + ',' + n.x + ',' + t + ',' + a.find((q) => q.y > 2).y + show(a.find((q) => q.y > 20));",
    ["[new P(1, 2), new P(3, 4)]", "a.map((q) => new P(q.y, q.x))"],
  ],
  [
    "one inside of another",
    "const a = [1, 2, 3], b = [10, 20]; let c = 0; const r = a.map((x) => b.reduce((s, y) => { c++; return s + x * y; }, x)); return all(r) + c + a.some((x) => b.some((y) => y === x * 10));",
    ["[1, 2, 3]", "[10, 20]", "a.map((x) => b.reduce((s, y) => { c++; return s + x * y; }, x))"],
  ],
  [
    "functions made inside",
    "const a = [1, 2, 3]; const f = a.map((x) => () => x * 2); const g = []; a.forEach((x) => { let y = x; g.push(() => y++); }); g[0](); return f[2]() + ',' + g[0]() + g[1]();",
    ["[1, 2, 3]"],
  ],
  [
    "what they read of their call",
    "const a = [1, 2]; let s = ''; a.forEach(function (x) { s += arguments.length + x; }); a.forEach(function (x) { s += typeof this; }); a.forEach(function g(x) { s += typeof g; }); a.forEach((x = 4) => { s += x; }); a.forEach((...x) => { s += x.length; }); return s;",
    [],
  ],
  [
    "an array that changes meanwhile",
    "const a = [1, 2]; let s = ''; a.forEach((x, i) => { if (i < 1) a.push(7); s += x + ':' + a.length + ';'; }); const b = a.map((x) => { a.push(x + 0.5); return a.length; }); return s + all(a) + all(b);",
    ["[1, 2]", "a.map((x) => { a.push(x + 0.5); return a.length; })"],
  ],
  [
    "exceptions",
    "const a = [1, 2, 3]; let s = 0; const f = (k) => { try { a.forEach((x) => { s += x; if (x === k) throw new Error('at ' + x); }); return 'none'; } catch (e) { return e.message; } finally { s += 100; } }; return f(2) + f(5) + s;",
    ["[1, 2, 3]"],
  ],
  [
    "the order of the arguments",
    "let s = ''; const a = [1, 2]; const say = (x) => { s += x; return x; }; const r = (say('a'), a).reduce((t, x) => t + x, say('b')); return s + r;",
    ["[1, 2]"],
  ],
  [
    "methods of instances",
    "class Q { constructor(k) { this.k = k; this.l = [k, k + 1]; } total(by) { const k = this.k; let t = 0; this.l.forEach((x) => { t += x * by + k; }); return t + this.l.reduce((s, x) => s + x * by, 0) + this.l.map((x) => x - by).length; } own() { return this.l.map((x) => x + this.k); } } const q = new Q(3), r = new Q(1.5); return q.total(2) + ',' + r.total(0.5) + all(q.own());",
    ["[k, k + 1]", "this.l.map((x) => x + this.k)", "this.l.map((x) => x - by)"],
  ],
  [
    "calls of the function around, from inside",
    "const a = [1, 2]; const f = (d, k) => { let t = k; a.forEach((x) => { if (d > 0) t += f(d - 1, x); else t += x; }); return t; }; return f(3, 1);",
    ["[1, 2]"],
  ],
  [
    "a generator around it",
    "const a = [1, 2]; function* g(k) { let t = 0; a.forEach((x) => { t += x * k; }); yield t; yield a.reduce((s, x) => s + x, t); } return [...g(3)].join();",
    ["[1, 2]"],
  ],
  [
    "instances in a generator",
    "const a = [new P(1, 2), new P(3, 4)]; function* g() { yield a.find((q) => q.y === 4).x; yield a.reduce((s, q) => q.x > s.x ? q : s).y; yield a.map((q) => { return new P(q.y, 0); })[1].x; let t = 0; a.forEach((q) => { let w = q; var z = q.add(w); if (w.x > 1) w = z; t += w.x; }); yield t; } return [...g()].join();",
    ["[new P(1, 2), new P(3, 4)]", "a.map((q) => { return new P(q.y, 0); })"],
  ],
  [
    "elements of a number vector as answers",
    "const a = [1, 2, 3]; const b = [1.5, 2.5, 3.5]; let s = 0; for (let i = 0; i < 3; i++) s += b[i]; return s + all(a.map((x) => b[x])) + show(a.reduce((t, x) => b[x], 0)) + show(a.reduce((t, x) => { return b[x - 1]; }, 0)) + a.some((x) => b[x + 5]) + show(a.find((x) => b[x] > 3));",
    ["[1, 2, 3]", "[1.5, 2.5, 3.5]", "a.map((x) => b[x])"],
  ],
];

describeArrays("#10780 callbacks in place", PROGRAMS);

/** The variables of a script are those of the program, and the callback has its own beside them. */
const SCRIPTS: readonly (readonly [name: string, code: string])[] = [
  ["a `var` of the same name", "var k = 'g'; A.forEach((x) => { var k = x; s += k; }); out = s + k;"],
  ["a `let` of the same name", "let k = 'g'; A.forEach((x) => { var k = x; s += k; }); out = s + k;"],
  [
    "the counter of a loop",
    "for (var i = 0; i < 3; i++) A.forEach((x) => { for (var i = 0; i < 2; i++) s += x; }); out = s + ':' + i;",
  ],
  ["a `var` that is read first", "var k = 1; A.forEach((x) => { out += show(k); k = x; var k; }); out += k;"],
  [
    "variables of the script",
    "var k = 1; let m = 0; A.forEach((x) => { k *= 2; m += k + x; let own = m; s += own; }); out = [k, m, s].join();",
  ],
  [
    "instances",
    "var B = [new P(1, 2), new P(3, 4)]; out = B.find((q) => q.y > 2).x + B.reduce((t, q) => q.x > t.x ? q : t).y;",
  ],
];

describe("#10780 callbacks in place in a script", { timeout: 120_000 }, () => {
  it.each(SCRIPTS)("%s", async (_name, code) => {
    const source = `${SHOW} var out = "", s = 0; var A = [1, 2, 3]; ${code} function test() { return out + s; }`;
    for (const target of TARGETS) expect((await run(source, "real", { target })).answer).toBe(engineAnswerOf(source));
  });
});
