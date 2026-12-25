// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9554) What a value of a JavaScript file is, js2 finds itself: the checker below throws when it is asked for the type
// of one. It still answers names, annotations, the library's declarations and the signatures of built-in methods.
import { describe, expect, it, vi } from "vitest";
import { ts } from "../src/ts-api.js";
import { JS_SOURCE_FILE_RE } from "../src/shared/js-source-file.js";
import {
  buildNumberProgram,
  expectedNumber,
  type NumberProgram,
  numberProgramSource,
} from "./helpers/number-programs.js";

vi.mock("../src/checker/program-type-checker.js", async (original) => {
  const { programTypeChecker } = await original<typeof import("../src/checker/program-type-checker.js")>();
  return { programTypeChecker: (program: ts.Program) => withoutInference(programTypeChecker(program)) };
});

function withoutInference(checker: ts.TypeChecker): ts.TypeChecker {
  /** `question`, refused for what `asked` finds to be in a JavaScript file. */
  const refusing =
    <Args extends unknown[], Answer>(
      question: (...args: Args) => Answer,
      asked: (...args: Args) => ts.Node | undefined,
    ) =>
    (...args: Args): Answer => {
      const node = asked(...args);
      if (node && !ts.isTypeNode(node) && JS_SOURCE_FILE_RE.test(node.getSourceFile().fileName))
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

/** `body` ends with `out`, a list of what it saw. The program answers a hash of its text. */
const seen = (module: string, body: string): NumberProgram => [
  module,
  `const out = []; ${body}
   const text = out.join(); let hash = text.length;
   for (let i = 0; i < text.length; i++) hash = (hash * 31 + text.charCodeAt(i)) | 0;
   return hash;`,
];

const PROGRAMS: Readonly<Record<string, NumberProgram>> = {
  "numbers through calls": [`function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }`, `return fib(15);`],
  "a variable that starts as undefined": seen(
    `var last; for (var i = 0; i < 3; i = i + 1) { var held; if (i === 0) held = 5; else last = held; }
     function get() { return last; }`,
    `out.push(typeof get(), get(), i);`,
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
});
