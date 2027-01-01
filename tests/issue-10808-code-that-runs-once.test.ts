// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10808: code runs once where one call runs it that runs once itself, however the function is written and called. */
import { describe, expect, it } from "vitest";
import { agrees, check, namesInGlobals, programOf } from "./helpers/sealed-programs.js";

const TIMEOUT = { timeout: 120_000 };
const BODY = "class Vec { constructor(x) { this.x = x; } plus(o) { return new Vec(this.x + o.x); } }";
const GET = "() => new Vec(1).plus(new Vec(2)).x";

describe("#10808 a class has a struct in", TIMEOUT, () => {
  it.each([
    ["a function in a variable", `const main = () => { ${BODY} get = ${GET}; }; main();`],
    ["a function expression", `var main = function () { ${BODY} get = ${GET}; }; main();`],
    ["a declared function", `main(); function main() { ${BODY} get = ${GET}; }`],
    ["a method of a class", `class App { main() { ${BODY} get = ${GET}; } } new App().main();`],
    ["a static method", `class App { static main() { ${BODY} get = ${GET}; } } App.main();`],
    ["a method of a literal", `const app = { main() { ${BODY} get = ${GET}; } }; app.main();`],
    [
      "a function that gives something back",
      `var made = (function () { ${BODY} return { get: ${GET} }; })(); get = made.get;`,
    ],
    ["a function with an early return", `(() => { if (!shared) return; ${BODY} get = ${GET}; })();`],
    ["a call with arguments", `((n) => { ${BODY} get = () => new Vec(n).plus(new Vec(2)).x; })(1);`],
    ["a call in an expression", `var n = 1 + (() => { ${BODY} get = ${GET}; return 1; })();`],
    [
      "functions in functions",
      `const outer = () => { const inner = () => { ${BODY} get = ${GET}; }; inner(); }; outer();`,
    ],
    ["a function that gets it", `const run = (step) => { step(); }; run(() => { ${BODY} get = ${GET}; });`],
    ["a function called with `call`", `const main = function () { ${BODY} get = ${GET}; }; main.call(shared);`],
  ])("%s", async (_, source) => {
    await check(`var get, shared = { n: 1 }; ${source} function test() { return get(); }`, ["Vec"]);
    expect(namesInGlobals()).toEqual(["Vec"]);
  });
});

/** Code that runs several times, or looks as if it ran once: each run has a class and names of its own. */
const AGAIN: readonly (readonly [what: string, body: string])[] = [
  ["a function called twice", `const main = () => { CLASS keep(A, () => n++); }; main(); main();`],
  ["a call in a loop", "const main = () => { CLASS keep(A, () => n++); }; for (let i = 0; i < 2; i++) main();"],
  [
    "a loop in the function around it",
    "const outer = () => { const inner = () => { CLASS keep(A, () => n++); }; let i = 0; while (i++ < 2) inner(); }; outer();",
  ],
  [
    "a function that calls itself",
    "const main = (again) => { CLASS keep(A, () => n++); if (again) main(false); }; main(true);",
  ],
  [
    "functions that call each other",
    "const main = (left) => { CLASS keep(A, () => n++); other(left); }; const other = (left) => { if (left) main(left - 1); }; main(1);",
  ],
  [
    "a helper called twice with one call inside",
    "const inner = () => { CLASS keep(A, () => n++); }; const outer = () => { inner(); }; outer(); outer();",
  ],
  [
    "a helper that gets its code twice",
    "const run = (step) => { step(); }; const code = () => { CLASS keep(A, () => n++); }; run(code); run(code);",
  ],
  [
    "a helper that gets two codes",
    "const run = (step) => step(); run(() => { CLASS keep(A, () => n++); }); run(() => { CLASS keep(A, () => n++); });",
  ],
  [
    "a helper that keeps the first code",
    "let first; const run = (step) => { first = first || step; first(); }; const outer = () => { run(() => { CLASS keep(A, () => n++); }); }; outer(); outer();",
  ],
  ["a callback of a built-in", "[1, 2].forEach(() => { CLASS keep(A, () => n++); });"],
  ["a getter", "const box = { get code() { CLASS keep(A, () => n++); return 1; } }; see(box.code + box.code);"],
  [
    "a getter that gets the function",
    "let calls = 0; const code = () => { CLASS keep(A, () => n++); }; const box = { get code() { if (calls++ < 1) this.code(); return code; } }; box.code();",
  ],
  ["a method of two objects", "class Box { code() { CLASS keep(A, () => n++); } } new Box().code(); new Box().code();"],
  ["a constructor", "const Box = function () { CLASS keep(A, () => n++); }; new Box(); new Box();"],
  [
    "a function called at a later time",
    "const code = () => { CLASS keep(A, () => n++); }; later.push(() => { code(); });",
  ],
  ["an optional call", "const code = () => { CLASS keep(A, () => n++); }; code?.(); code?.();"],
  [
    "a call with `apply` and `bind`",
    "const code = function () { CLASS keep(A, () => n++); }; code.apply(null, []); code.bind(null)();",
  ],
  ["a tagged template", "const code = () => { CLASS keep(A, () => n++); }; code`a`; code`b`;"],
  [
    "a generator",
    "const code = function* () { CLASS keep(A, () => n++); yield 1; }; for (const v of code()); for (const v of code());",
  ],
  [
    "a computed name of a class in a loop",
    "for (let i = 0; i < 2; i++) { class B { [(() => { CLASS keep(A, () => n++); return 'k'; })()]() {} } }",
  ],
  ["a field", "class B { f = (() => { CLASS keep(A, () => n++); return 1; })(); } new B(); new B();"],
  [
    "a throw that is caught and tried again",
    "const code = () => { CLASS keep(A, () => n++); throw 1; }; const attempt = () => { try { code(); } catch { return 1; } return 0; }; see(attempt() + attempt());",
  ],
];

/** What a function makes in one run, while another run uses it. */
const KEPT: readonly (readonly [what: string, body: string])[] = [
  ["an object", "const o = { v: 1 }; kept = kept || o; see(typeof kept.v); o.v = 'x'; see(typeof kept.v);"],
  [
    "a prototype",
    "function A() {} kept = kept || A; see(typeof new kept().m); A.prototype.m = 1; see(typeof new kept().m);",
  ],
  ["a class", "class A { static n = 1; } kept = kept || A; see(typeof kept.n); A.n = 'x'; see(kept === A);"],
];

describe("#10808 a helper that runs the first function it got again knows", TIMEOUT, () => {
  it.each(KEPT)("%s", async (_, body) => {
    await agrees(
      programOf(`class Point { constructor(x) { this.x = x; } } see(new Point(1).x);
      let first, kept;
      const run = (step) => { first = first || step; first(); };
      const outer = () => { run(() => { ${body} }); };
      outer(); outer();`),
    );
  });
});

describe("#10808 a program answers as in the engine with", TIMEOUT, () => {
  it.each(AGAIN)("%s", async (_, body) => {
    const code = body.replaceAll(
      "CLASS",
      "class A { constructor(v) { this.v = v; } up() { return new A(this.v + 1); } } let n = 1;",
    );
    await agrees(
      programOf(`const classes = [], counts = [], later = [];
      const keep = (A, count) => { classes.push(A); counts.push(count); };
      ${code}
      later.forEach((run) => { run(); run(); });
      see(classes.length);
      see(classes.map((A) => new A(1).up().v).join());
      see(classes.length < 2 || classes[0] === classes[1]);
      for (const count of counts) { count(); count(); }
      see(counts.map((count) => count()).join());`),
    );
  });
});
