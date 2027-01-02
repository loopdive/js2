// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10920: closures refer to the environment of the function that makes them, instead of copying what is in it. */
import { describe, expect, it } from "vitest";
import {
  buildNumberProgram,
  expectedNumber,
  numberProgramSource,
  type NumberProgram,
} from "./helpers/number-programs.js";
import { watFunction } from "./helpers/wat-functions.js";

/** Every function takes what it needs from several levels: constants, variables, functions and its own parameters. */
const LEVELS = `
function level0(a, b, c, text) {
  let n = 0;
  const list = [a, b, c];
  function tell(x) { n += x; return list.length + text.length; }
  return function level1(d, e) {
    let m = d;
    const two = (x) => { m++; return a * x + b + c + list[1] + tell(x) + d; };
    function even(x) { return x === 0 ? a + b + e : odd(x - 1) + c; }
    function odd(x) { m += x; return x === 0 ? list[0] + tell(1) + d : even(x - 1) + b; }
    return {
      deep: (f) => { let k = f; return () => [a, b, c, d, e].map((x) => x * ++k + even(f) + two(x) + n + m).reduce((x, y) => x + y, text.length); },
      again: (times) => { let s = 0; for (let i = 0; i < times; i++) { const g = () => a + b + c + d + i + even(i); s += g(); } return s + m; },
      own: function self(x) { return x > 2 ? self(x - 1) + a + b + c : two(x) + d + e; },
      *steps() { for (let i = a; i < a + 3; i++) yield (() => i + b + c + d + even(i & 3))(); },
      even, odd,
    };
  };
}`;
const programs: Readonly<Record<string, NumberProgram>> = {
  "several levels": [
    LEVELS,
    `const one = level0(1, 2, 3, "abc"), x = one(4, 5), y = one(6, 7), z = level0(7, 8, 9, "z")(1, 2);
     const f = x.deep(2), g = y.deep(3); let s = 0;
     for (const o of [x, y, z]) { s = s * 7 % 1000003 + o.again(4) + o.own(5) + o.even(3) + o.odd(2); for (const v of o.steps()) s += v; }
     return s * 3 + f() * 5 + g() * 11 + f() * 13;`,
  ],
  "a variable that changes after the closure is made": [
    `function outer(a, b, c) { let d = a; return () => { const g = () => a + b + c + d; d += 5; const h = g(); d = b; return h * 100 + g(); }; }`,
    `const f = outer(1, 2, 3); return f() * 10000 + f();`,
  ],
  "functions that are objects": [
    `function outer(a, b, c) { return () => { function one() { return a + b + c; } one.tag = a; return [one, () => one.tag + b + c + one()]; }; }`,
    `const f = outer(1, 2, 3), p = f(), q = f(); p[0].tag = 10; return p[0] !== q[0] && p[1]() === 21 && q[1]() === 12 ? p[0]() : -1;`,
  ],
  "versions for constants and callbacks": [
    `function outer(l, a, b) {
       return (n) => {
         let calls = 0;
         function sum(k, n) { let s = 0; calls++; for (let i = 0; i < l.length; i++) s = (s + l[i] + a) * k; return n === 0 ? s + b : s + sum(1, n - 1); }
         function each(f) { let s = 0; for (const x of l) s += f(x) + a + b; return s; }
         return sum(2, n) * 10 + calls + each((x) => x + a + b + n) + each((x) => x * calls + a * b);
       };
     }`,
    `const f = outer([1, 2, 3], 4, 5); return f(3) * 1000 + f(0) + outer([2], 1, 1)(1);`,
  ],
  "only inner closures alive while memory is collected": [
    `function outer(a, b, t) { let n = 0; const o = { v: a.v + 1 }; return (d, e) => { const big = [d.v, e.v]; return () => { n++; return a.v + b.v * 2 + d.v * 5 + e.v * 7 + t.length + o.v + big[1] + n; }; }; }
     const made = (i) => outer({ v: i }, { v: i + 1 }, "s" + i)({ v: i + 3 }, { v: i + 4 });`,
    `const kept = []; let s = 0;
     for (let i = 0; i < 300; i++) kept.push(made(i));
     for (let r = 0; r < 300000; r++) { const g = made(r & 1023); if ((r & 1023) === 0) kept[r % 300] = g; if ((r & 255) === 0) s = (s * 3 + kept[(r >> 3) % 300]() + g()) % 1000003; }
     for (const g of kept) s = (s * 7 + g()) % 1000003;
     return s;`,
  ],
};

describe.each(["wasmgc", "linear"] as const)("#10920 environments of outer functions on %s", (backend) => {
  it.each(Object.entries(programs))("%s", async (_name, program) => {
    const source = numberProgramSource(program);
    const built = await buildNumberProgram(source, backend);
    expect(built.value).toBe(expectedNumber(source));
  });
});

it("captures one environment instead of its values", async () => {
  const program: NumberProgram = [
    `function outer(a, b, c, d) { return (k) => [(x) => a.v + b.v + c.v + d.v + x * k, (x) => a.v * b.v - x]; }`,
    `const f = outer({ v: 1 }, { v: 2 }, { v: 3 }, { v: 4 })(5); return f[0](6) * 100 + f[1](7);`,
  ];
  const { wat } = await buildNumberProgram(numberProgramSource(program), "linear", false, { emitWat: true });
  // The function that makes both closures reads none of the four objects, and each closure reads what it needs.
  const loads = (name: string) => watFunction(wat!, name).match(/i64\.load\b/g)?.length ?? 0;
  expect(["", "__closure_1", "__closure_2"].map((name) => loads(`outer__body_0__closure_0${name}`))).toEqual([0, 4, 2]);
});
