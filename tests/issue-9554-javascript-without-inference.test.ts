// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9554) What a value of a JavaScript file is, js2 finds itself: the checker below throws when it is asked for the type
// of one. It still answers names, annotations, the library's declarations and the signatures of built-in methods.
import { describe, expect, it, vi } from "vitest";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { JS_SOURCE_FILE_RE } from "../src/shared/js-source-file.js";
import { laneOptions } from "./helpers/backend-parity.js";
import {
  buildNumberProgram,
  expectedNumber,
  type NumberProgram,
  numberProgramSource,
  seen,
} from "./helpers/number-programs.js";

vi.mock("../src/checker/program-type-checker.js", async (original) => {
  const { programTypeChecker } = await original<typeof import("../src/checker/program-type-checker.js")>();
  return { programTypeChecker: (program: ts.Program) => withoutInference(programTypeChecker(program)) };
});

function withoutInference(checker: ts.TypeChecker): ts.TypeChecker {
  /** `question`, refused for what `asked` finds in a JavaScript file without a type that the compiler declared. */
  const refusing =
    <Args extends unknown[], Answer>(
      question: (...args: Args) => Answer,
      asked: (...args: Args) => ts.Node | undefined,
    ) =>
    (...args: Args): Answer => {
      const node = asked(...args);
      if (
        node &&
        !ts.isTypeNode(node) &&
        !(node as { type?: ts.TypeNode }).type &&
        JS_SOURCE_FILE_RE.test(node.getSourceFile().fileName)
      )
        throw new Error(`asked TypeScript for the type of ${node.getText()}`);
      return question(...args);
    };
  return {
    ...checker,
    getTypeAtLocation: refusing(checker.getTypeAtLocation, (node) => node),
    getTypeOfSymbol: refusing(checker.getTypeOfSymbol, (symbol) => symbol.valueDeclaration),
    getTypeOfSymbolAtLocation: refusing(checker.getTypeOfSymbolAtLocation, (symbol) => symbol.valueDeclaration),
    getContextualType: refusing(checker.getContextualType, (node) => node),
    getReturnTypeOfSignature: refusing(checker.getReturnTypeOfSignature, (signature) => signature.declaration),
  };
}

const PROGRAMS: Readonly<Record<string, NumberProgram>> = {
  "numbers through calls": [`function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }`, `return fib(15);`],
  "a variable that starts as undefined": seen(
    `var last; for (var i = 0; i < 3; i = i + 1) { var held; if (i === 0) held = 5; else last = held; }
     function get() { return last; }`,
    `out.push(typeof get(), get(), i);`,
  ),
  "elements that are texts, taken from an array until it has none": seen(
    `const a = ["a", "b"], b = ["c"];`,
    `for (let i = 0; i < 3; i++) { const x = a.pop(); out.push(typeof x, x === undefined ? "none" : x + 1); }
     for (let i = 0; i < 2; i++) { const x = b.shift(); out.push(typeof x, String(x)); }`,
  ),
  "a loop over texts, one of which is undefined": seen(
    `const a = ["a", undefined, "b"];`,
    `for (const x of a) out.push(typeof x, x === undefined ? "none" : x + 1);`,
  ),
  "a result that only the flow knows": seen(
    `const yes = true, two = yes + 1; function get() { return two; } function sum(a, b) { let z = yes + 1; z = a + b; return z; }`,
    `out.push(typeof get(), get(), typeof sum(1, 2), sum(1, 2));`,
  ),
  "null and undefined as operands": seen(
    ``,
    `const yes = out.length === 0; let a = 1; a += null; let b = yes + 1; b += null; let c = 1; c += undefined; let d = 3; d *= null;
     out.push(a, b, c, d, -null, ~null, +null);`,
  ),
  "arrays, objects and closures": seen(
    `class Point { constructor(x) { this.x = x; } twice() { return this.x * 2; } }`,
    `const points = [new Point(1), new Point(2)]; const add = (k) => (v) => v + k; const list = [3, 1, 2];
     const { x } = points[1]; const names = Object.keys({ a: 1, b: "2" });
     out.push(points[1].twice(), add(1)(x), add("s")(x), list[9], list.map((v) => v * x).join("-"), names.length, "abc".indexOf("c"));`,
  ),
  "patterns over arrays": seen(
    ``,
    `let a = 1, b = 2; [a, b] = [b, a]; const [first, , third = 7] = [a, b]; let c; [c] = "xy";
     out.push(a, b, first, third, c, [3, 4].reduce((sum, v) => sum + v, "i"));`,
  ),
  "a String object as an iterable": seen(
    `function size(s) { return [...s].length; }`,
    `const [x] = new String("ab"); for (const c of new String("cd")) out.push(c);
     out.push(x, size(new String("abc")), Math.max(...new String("12")));`,
  ),
  "a function that a variable holds until something else": seen(
    `const one = () => 1;`,
    `let own = () => 2; const read = () => own; out.push(read()()); own = null; out.push(read());
     let named = one; const readNamed = () => named; out.push(readNamed()()); named = 5; out.push(readNamed());
     let either = out.length ? () => 3 : one; const clear = () => { either = null; }; out.push(either()); clear(); out.push(either);
     let own2 = function () { return 4; }; out.push(own2()); own2 = undefined; out.push(typeof own2);`,
  ),
  "what a function value answers": seen(
    `function date() { const make = () => new Date(5); return make(); }
     function none() { const make = () => null; return make(); }
     function made() { const make = () => ({ a: 3 }); return make(); }`,
    `out.push(date().getTime(), none(), made().a);`,
  ),
  "results of several types": seen(
    `const pick = (n) => (n > 1 ? "x" : n); function maybe(n) { if (n) return 1; } function parsed() { return JSON.parse("[1]"); }`,
    `out.push(typeof pick(1), typeof pick(2), typeof maybe(0), typeof maybe(1), typeof parsed()[0], typeof (out.length && null));`,
  ),
};

describe.each(["wasmgc", "linear"] as const)("the answers on %s", (backend) => {
  it.each(Object.entries(PROGRAMS))("%s", async (_name, program) => {
    const source = numberProgramSource(program);
    expect((await buildNumberProgram(source, backend)).value).toBe(expectedNumber(source));
  });

  // A call of a function that the program only holds as a value answers a value of any type.
  it.each(["[1]", "new Date(0)", "null", "{ a: 1 }", "/a/", "1n", "(x) => x", "true"])(
    "a function that returns %s from an inner one",
    async (value) => {
      const module = `const i = () => (${value}); function o() { var i = function () { return ${value}; }; return i(); }
        function p() { return (function () { return ${value}; })(); } function q() { return i(); } function r() { return (0, i)(); }
        function maker() { return function () { return ${value}; }; } function s() { return maker()(); }`;
      const same = ["o", "p", "q", "r", "s"].map((name) => `typeof ${name}() === typeof (${value})`).join(" && ");
      const source = numberProgramSource([module, `return ${same} ? 1 : 0;`]);
      expect((await buildNumberProgram(source, backend)).value).toBe(1);
    },
  );

  it("a recursive text from another module", async () => {
    const files = {
      "text.js": `export function rec(n) { return n ? rec(n - 1) : "e"; }`,
      "main.js": `import { rec } from "./text.js"; export function run() { return rec(2) === "e" ? 1 : 0; }`,
    };
    const result = await compileMulti(files, "main.js", {
      ...laneOptions(backend),
      allowJs: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
    expect(result.errors).toEqual([]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(result.binary as BufferSource));
    expect((exports.run as () => number)()).toBe(1);
  });
});
