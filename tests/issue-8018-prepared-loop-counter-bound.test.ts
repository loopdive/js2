// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8018: on the Prepared path a `for` counter is int32 only when its bound and its writes prove it. Every program
// runs through the Prepared front door (standalone) and in Node, and the two must agree. The proven loops must also
// keep their `i32` counter slot, and the planner its `i32` element inference. The element case asks the planner
// directly: through the Prepared front door a function that builds an array lowers to `unreachable` today.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { analyzeSource } from "../src/checker/index.js";
import { TsCheckerOracle } from "../src/checker/oracle.js";
import { provenI32Counters } from "../src/ir/analysis/loop-shape.js";
import { planI32ArrayElements } from "../src/ir/array-element-lowering.js";
import { collectMutatedLetNames } from "../src/ir/function-hoisting.js";
import { compile } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { ts } from "../src/ts-api.js";

async function prepared(source: string): Promise<{ result: number; wat: string }> {
  const compiled = await compile(source, {
    target: "standalone",
    fileName: "counter.ts",
    emitWat: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
  });
  if (!compiled.success) throw new Error(compiled.errors.map((error) => error.message).join("\n"));
  const exports = instantiatePreparedArtifact(compiled).instance.exports;
  (exports.__module_init as (() => void) | undefined)?.();
  return { result: +(exports.run as () => unknown)(), wat: compiled.wat ?? "" };
}

function node(source: string): number {
  const compilerOptions = { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 };
  const exports: { run?: () => unknown } = {};
  runInNewContext(ts.transpileModule(source, { compilerOptions }).outputText, { exports });
  return +exports.run!();
}

const counted = (head: string, n: string, start = 2147483640) => `
function count(n: number): number {
  let c = 0;
  for (let i = ${start}; ${head}) { c = c + 1; if (c > 100) break; }
  return c;
}
export function run(): number { return count(${n}); }`;

const summed = (loop: string, args: string, params = "n: number") => `
function f(${params}): number {
  let s = 0;
  ${loop}
  return s;
}
export function run(): number { return f(${args}); }`;

describe("#8018 Prepared counters agree with JavaScript", () => {
  it.each<[string, string]>([
    ["`i++` under a parameter bound", counted("i < n; i++", "2147483650")],
    ["`i += 1` under a parameter bound", counted("i < n; i += 1", "2147483650")],
    ["a bound one past the start", counted("i < n; i++", "2147483648", 2147483647)],
    ["a parameter bound of 2^31 - 1", counted("i < n; i++", "2147483647")],
    ["a literal bound of 2^31", counted("i < 2147483648; i++", "0")],
    ["`i <= n`", counted("i <= n; i++", "2147483650")],
    ["`i <= 2147483647`", counted("i <= 2147483647; i++", "0")],
    ["a negative start counting down past -2^31", counted("i > n; i--", "-2147483650", -2147483640)],
    [
      "a bound written in the body",
      `function count(n: number): number {
        let c = 0;
        for (let i = 2147483640; i < n; i++) { c = c + 1; if (c > 100) break; if (i === 2147483641) n = 2147483650; }
        return c;
      }
      export function run(): number { return count(2147483647); }`,
    ],
    [
      "a counter stepped again in the body",
      summed("for (let i = 0; i < 10; i++) { i += 2000000000; i += 2000000000; s = s + i; }", "0"),
    ],
    [
      "a counter written in the body, read through `| 0`",
      summed(
        "for (let i = 2147483646; i < n; i++) { if (k > 100) i = i * 1; s = s + (i | 0); }",
        "2147483650, 0",
        "n: number, k: number",
      ),
    ],
    [
      "a counter written in the body, read through `>> 1`",
      summed(
        "for (let i = 2147483646; i < n; i++) { if (k > 100) i = i * 1; s = s + (i >> 1); }",
        "2147483650, 0",
        "n: number, k: number",
      ),
    ],
    [
      "a fraction written into the counter",
      summed("for (let i = 0; i < n; i++) { i = i * 3000000000; s = s + (i | 0); }", "10"),
    ],
    [
      "a copy of a counter the matcher rejects",
      summed("for (let i = 2147483646; i !== n; i++) { const j = i; s = s + (j | 0); }", "2147483650"),
    ],
    [
      "a wrapped counter read through `| 0` before the break",
      summed(
        "let c = 0; for (let i = 2147483646; i < n; i++) { c = c + 1; if (c > 4) break; s = s + (i | 0); }",
        "2147483650",
      ),
    ],
    [
      "the length of an `any` array",
      `function count(a: any): number {
        let c = 0;
        for (let i = 2147483640; i < a.length; i++) { c = c + 1; if (c > 100) break; }
        return c;
      }
      export function run(): number { const a: any = []; a.length = 2147483650; return count(a); }`,
    ],
    [
      "a second binding with the counter's name",
      summed("for (let i = 0; i < 10; i++) { s = s + 1; } { let i = n * 1e10; s = s + (i | 0); }", "1"),
    ],
    [
      "a module binding with the counter's name, read after the loop",
      `let i = 1e10;
      function f(): number { let s = 0; for (let i = 0; i < 3; i++) { s = s + 1; } return s + (i | 0); }
      export function run(): number { return f(); }`,
    ],
    [
      "a `var` counter read after its loop",
      `function f(): number { let s = 0; for (var i = 0; i < 10; i++) { s = s + 1; } return s + (i | 0); }
      export function run(): number { return f(); }`,
    ],
  ])("%s", async (_name, source) => {
    expect((await prepared(source)).result).toBe(node(source));
  });

  it("leaves a counter under a parameter bound in f64", async () => {
    expect((await prepared(counted("i < n; i++", "2147483650"))).wat).toMatch(/\(local \$\$slot_i f64\)/);
  });
});

describe("#8018 proven counters keep their i32 slot", () => {
  it.each<[string, string]>([
    ["`i < 10`", summed("for (let i = 0; i < 10; i++) { s = s + (i | 0); }", "0")],
    [
      "`i < s.length` over a string",
      summed("for (let i = 0; i < t.length; i++) { s = s + +t.charCodeAt(i); }", '"hello"', "t: string"),
    ],
    ["a literal bound of 2^31 - 1", counted("i < 2147483647; i++", "0")],
    ["`i >= 0` counting down", summed("for (let i = 10; i >= 0; i--) { s = s + i; }", "0")],
  ])("%s", async (_name, source) => {
    const { result, wat } = await prepared(source);
    expect(result).toBe(node(source));
    expect(wat).toMatch(/\(local \$\$slot_i i32\)/);
  });
});

describe("#8018 the planner keeps i32 elements only under a proven bound", () => {
  function plan(bound: string) {
    const source = `export function f(n: number): number {
      const out: number[] = [];
      for (let i = 0; i < ${bound}; i++) { out.push(i); }
      return out.length;
    }`;
    const { sourceFile, checker } = analyzeSource(source, "issue-8018-plan.ts");
    const fn = sourceFile.statements.find(ts.isFunctionDeclaration)!;
    const oracle = new TsCheckerOracle(checker);
    const mutatedLets = collectMutatedLetNames(fn.body, true);
    const proven = provenI32Counters(fn, oracle);
    const { i32Slots, emptyArrayInference } = planI32ArrayElements(fn, mutatedLets, false, oracle, proven);
    let literal: ts.ArrayLiteralExpression | undefined;
    const find = (node: ts.Node): void => {
      if (ts.isArrayLiteralExpression(node)) literal = node;
      ts.forEachChild(node, find);
    };
    find(fn);
    const element = emptyArrayInference.resultForLiteral(literal!);
    return {
      slots: [...(i32Slots ?? [])].map((decl) => decl.name.getText()),
      int32Elements: element?.kind === "resolved" && element.int32Narrowed,
    };
  }

  it("narrows the counter and the elements under `i < 10`", () => {
    expect(plan("10")).toEqual({ slots: ["i"], int32Elements: true });
  });

  it("narrows neither under `i < n`", () => {
    expect(plan("n")).toEqual({ slots: [], int32Elements: false });
  });
});
