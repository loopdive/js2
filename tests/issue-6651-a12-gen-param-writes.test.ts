// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #6651 A12 — what a generator writes to a parameter is still there after a `yield`, also when it writes through
// `arguments`, which shares its elements with the parameters in sloppy code.
import { describe, expect, it } from "vitest";
import { bothAnswers } from "./helpers/both-answers.js";
import { prints } from "./helpers/prepared-print-agreement.js";

/** What `body` returns after the declarations of `prelude`, in a module (strict code); the same in Node. */
async function run(body: string, prelude: string): Promise<unknown> {
  const { js2, node } = await bothAnswers(`${prelude}\nexport function test(): any {\n${body}\n}`, "test");
  expect(js2).toEqual(node);
  return js2;
}

/** The same in a script, whose functions are sloppy. */
const runSloppy = (body: string, prelude: string, answer: number) =>
  prints(`${prelude}\nfunction test() {\n${body}\n}\nprint(test());`.replace(/: any\b/g, "").replace("d?", "d"), [
    String(answer),
  ]);

describe("#6651 A12 · the mapped `arguments` object keeps aliasing across a suspension", () => {
  it("target row: writes through `arguments` before the first yield are seen after each resume", async () => {
    const prelude = `function* g(a: any, b: any, c: any, d?: any) {
  arguments[0] = 32;
  arguments[1] = 54;
  arguments[2] = 333;
  yield a;
  yield b;
  yield c;
  yield d;
}`;
    const body = `var iter = g(23, 45, 33);
var r1 = iter.next(); var r2 = iter.next(); var r3 = iter.next(); var r4 = iter.next(); var r5 = iter.next();
return (r1.value === 32 ? 1 : 0) + (r2.value === 54 ? 10 : 0) + (r3.value === 333 ? 100 : 0)
  + (r4.value === undefined && r4.done === false ? 1000 : 0) + (r5.done === true ? 10000 : 0);`;
    await runSloppy(body, prelude, 11111);
  });

  it("a write through `arguments` AFTER a yield reaches the parameter read after the next one", async () => {
    const prelude = `function* g(a: any) { yield 0; arguments[0] = 11; yield 0; yield a; }`;
    await runSloppy("var i = g(1); i.next(); i.next(); return i.next().value;", prelude, 11);
  });

  it("an escaping `arguments` (passed to a function)", async () => {
    const prelude = `function set0(args: any) { args[0] = 7; }
function* g(a: any) { set0(arguments); yield 0; yield a; }`;
    await runSloppy("var i = g(1); i.next(); return i.next().value;", prelude, 7);
  });
});

describe("#6651 A12 · a direct write to a parameter survives a suspension", () => {
  it("assignment before the first yield", async () => {
    const prelude = `function* g(a: any) { a = 5; yield a; yield a; }`;
    expect(
      await run("var i = g(1); var x = i.next().value; return x === 5 && i.next().value === 5 ? 1 : 0;", prelude),
    ).toBe(1);
  });

  it("assignment between two yields", async () => {
    const prelude = `function* g(a: any) { yield a; a = 7; yield 0; yield a; }`;
    expect(await run("var i = g(1); i.next(); i.next(); return i.next().value;", prelude)).toBe(7);
  });

  it("postfix update, compound assignment and destructuring assignment", async () => {
    const prelude = `function* g(a: any, b: any, c: any) { a++; b += 2; [c] = [6]; yield 0; yield a + b + c; }`;
    expect(await run("var i = g(1, 1, 1); i.next(); return i.next().value;", prelude)).toBe(2 + 3 + 6);
  });

  it("the value `next(v)` delivers to `a = yield` survives the NEXT suspension", async () => {
    const prelude = `function* g(a: any) { a = yield 1; yield 0; yield a; }`;
    expect(await run("var i = g(1); i.next(); i.next(42); return i.next().value;", prelude)).toBe(42);
  });

  it("a `var` re-declaration of the parameter", async () => {
    const prelude = `function* g(a: any) { var a = 5; yield 0; yield a; }`;
    expect(await run("var i = g(1); i.next(); return i.next().value;", prelude)).toBe(5);
  });

  it("a numeric parameter keeps its write", async () => {
    const prelude = `function* g(a: number) { a = a + 1; yield a; yield a; }`;
    expect(
      await run("var i = g(1); var x = i.next().value; return x === 2 && i.next().value === 2 ? 1 : 0;", prelude),
    ).toBe(1);
  });

  it("class generator method (strict, unmapped `arguments`)", async () => {
    const prelude = `class C { *m(a: any) { a = 5; yield 0; yield a; } }`;
    expect(await run("var i = new C().m(1); i.next(); return i.next().value;", prelude)).toBe(5);
  });

  it("object-literal generator method", async () => {
    const prelude = `var o: any = { *m(a: any) { a = 5; yield 0; yield a; } };`;
    expect(await run("var i = o.m(1); i.next(); return i.next().value;", prelude)).toBe(5);
  });

  it("generator function expression with a defaulted parameter", async () => {
    const prelude = `var g: any = function* (a: any = 3) { a = a + 5; yield 0; yield a; };`;
    expect(await run("var i = g(); i.next(); return i.next().value;", prelude)).toBe(8);
  });
});

describe("#6651 A12 · neighbouring behaviour", () => {
  it("strict generator — `arguments` is unmapped, the parameter keeps its value", async () => {
    const prelude = `function* g(a: any) { "use strict"; arguments[0] = 13; yield a; yield a; yield arguments[0]; }`;
    const body = `var i = g(1); var x = i.next().value; var y = i.next().value; var z = i.next().value;
return x === 1 && y === 1 && z === 13 ? 1 : 0;`;
    expect(await run(body, prelude)).toBe(1);
  });

  it("non-generator sloppy function — mapped `arguments` still aliases", async () => {
    const prelude = `function f(a: any) { arguments[0] = 2; var x = a; a = 3; return x * 10 + arguments[0]; }`;
    await runSloppy("return f(1);", prelude, 23);
  });

  it("a parameter write is still visible through `arguments` after suspensions", async () => {
    const prelude = `function* g(a: any) { yield 0; a = 9; yield 0; yield arguments[0]; }`;
    await runSloppy("var i = g(1); i.next(); i.next(); return i.next().value;", prelude, 9);
  });

  it("parameters nothing writes", async () => {
    const prelude = `function* g(a: number, b: number) { yield a; yield b; yield a + b; }`;
    const body = `var i = g(1, 2); var x = i.next().value; var y = i.next().value; var z = i.next().value;
return x === 1 && y === 2 && z === 3 ? 1 : 0;`;
    expect(await run(body, prelude)).toBe(1);
  });
});
