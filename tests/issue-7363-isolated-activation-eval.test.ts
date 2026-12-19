// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import {
  literalDynamicCodeTexts,
  pairLiteralDynamicCodeSources,
  verifyLiteralDynamicCodeSources,
} from "../src/ir/eval/literal-dynamic-code.js";
import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";

const owner = (text: string) => `(function(){eval(${JSON.stringify(text)})})();`;
const body = "{ function mark() { return 73; } } out = mark;";
const rows = (program: string) => literalDynamicCodeTexts("test.js", program, true).map((row) => row.kind);
const options = {
  fileName: "test.js",
  allowJs: true,
  scriptGoal: true,
  inferModuleStrictArguments: false,
  skipSemanticDiagnostics: true,
  backend: "wasmgc",
  target: "standalone",
  deferTopLevelInit: true,
  optimize: false,
  sourceMap: false,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
} as const;

describe("private activation for one direct sloppy eval", () => {
  it.each([
    ["preexisting var", "var mark=19; prior=mark; {function mark(){return 73}} out=mark;", "prior!==19 || out()!==73"],
    [
      "two variable environments",
      "prior=mark; {function mark(){return 1}} {function mark(){return 2}} out=mark;",
      "prior!==undefined || out()!==2",
    ],
    ["branch untaken", "out=mark; if(false) {function mark(){return 1}}", "out!==undefined"],
  ])("%s", async (_label, text, condition) => {
    for (const inverse of [false, true]) {
      const source = `var prior,out; ${owner(text)} if (${inverse ? "!(" + condition + ")" : condition}) throw 1;`;
      expect(rows(source)).toEqual(["activation-eval"]);
      const result = await compile(source, options);
      expect(requiredPreparedEmission(result)?.units.sources.map((s) => s.file)).toContain("<activation-eval:0>.js");
      const artifact = instantiatePreparedArtifact(result);
      expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary!))).toEqual([]);
      const exec = artifact.instance.exports.__module_init as () => void;
      if (inverse) {
        expect(() => runInNewContext(source)).toThrow();
        expect(exec).toThrow(WebAssembly.Exception);
      } else {
        expect(() => runInNewContext(source)).not.toThrow();
        expect(exec).not.toThrow();
      }
    }
  });
  it.each([
    ["strict caller", '"use strict";var out;' + owner(body)],
    ["nonempty caller", "var out;(function(){var x;eval(" + JSON.stringify(body) + ")})();"],
    ["default caller parameter", "var out;(function(out=1){eval(" + JSON.stringify(body) + ")})(1);"],
    ["module", "export {};var out;" + owner(body)],
    ["dynamic callee", 'var out; var x = globalThis; x["ev"+"al"]=function(){};' + owner(body)],
    ["external accessor", 'var out; Object.defineProperty(globalThis,"out",{set:function(){}});' + owner(body)],
    ["colliding var initializer", "var out=7;var out;" + owner(body)],
    ["preexisting global", "var NaN;" + owner("{function mark(){}} NaN=mark;")],
    ...[
      "delete mark;",
      "eval('var x');",
      "out=arguments;",
      "out=this;",
      "out=unknown;",
      "out();",
      "out=mark.caller;",
      "let x=1;",
      "var x = new.target;",
    ].map((s) => [s, "var out;" + owner(body + s)]),
  ])("refuses %s", (_label, source) => expect(rows(source!)).toEqual([]));
  it.each([
    [
      "repeated calls with a live value and an omitted argument",
      'var before,after;function probe(x){eval("before=x;{function x(){return 9}}after=x;");}probe(17);if(before!==17 || after()!==9)throw 1;probe();if(before!==undefined || after()!==9)throw 2;',
    ],
    [
      "existing parameter cannot be deleted",
      'var out;function probe(x){eval("out=delete x;");}probe(7);if(out!==false)throw 1;',
    ],
    [
      "declaration instantiation precedes the first statement",
      'var out;function probe(x){eval("out=x;function x(){return 9}");}probe(17);if(out()!==9)throw 1;',
    ],
    [
      "two independent eval sources",
      'var first,second;function a(x){eval("first=x;");}function b(y){eval("second=y;");}a(11);b(22);if(first!==11 || second!==22)throw 1;',
    ],
    [
      "both live parameters retain object identity",
      'var first,second;function probe(x,y){eval("first=x;second=y");}var a={},b={};probe(a,b);if(first!==a || second!==b)throw 1;',
    ],
    [
      "a parameterless declared caller instantiates fresh vars on every call",
      'var seen;function probe(){eval("seen=v;var v=1;");}probe();probe();if(seen!==undefined)throw 1;',
    ],
    [
      "a parameterless declared caller instantiates a fresh function on every call",
      'var seen,out;function probe(){eval("seen=get;function get(){return 1} out=get;");}probe();var first=out;probe();if(seen!==out || first===out)throw 1;',
    ],
    [
      "closures capture fresh bindings",
      'var out;function probe(x){eval("function get(){return x} out=get;");}probe(3);var first=out;probe(8);if(first()!==3 || out()!==8 || first===out)throw 1;',
    ],
  ])("%s", async (_label, source) => {
    expect(() => runInNewContext(source)).not.toThrow();
    expect(rows(source).length).toBeGreaterThan(0);
    const result = await compile(source, options);
    expect(result.errors).toEqual([]);
    expect(requiredPreparedEmission(result)?.units.sources.map((s) => s.file)).toContain("<activation-eval:0>.js");
    expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary!))).toEqual([]);
    expect(instantiatePreparedArtifact(result).instance.exports.__module_init as () => void).not.toThrow();
  });
  it.each([
    'var out;function f(x){eval("var b=x; var c=b; c();");}',
    'var out;function f(x){eval("function cb(){};cb=out;cb()");}',
    'var out;function f(x){eval("delete fresh;var fresh;");}',
    'var out;function f(x){eval("out=x;"+1);}',
    'var out;function f(x){eval("out=x");}function g(s){eval(s);}',
  ])("rejects unverifiable scope or callee provenance", (source) => expect(rows(source)).toEqual([]));
  it("requires the receipt to hold every direct source", () => {
    const source = 'var out;function f(x){eval("out=x");}function g(y){eval("out=y");}';
    const [row] = literalDynamicCodeTexts("test.js", source, true);
    const ast = analyzeMultiSource({ "test.js": source, [row!.name]: row!.text }, "test.js", undefined, {
      allowJs: true,
    });
    const pairs = pairLiteralDynamicCodeSources(ast.entryFile, ast.sourceFiles, [row!], true);
    expect(() => verifyLiteralDynamicCodeSources(pairs, ast.sourceFiles, ast.entryFile, true)).toThrow(
      /every closed eval source/,
    );
  });
  it("keeps an outer lexical binding distinct from the fresh eval var", async () => {
    const source = `let mark = 11;var out;${owner(body)} if (mark!==11 || out()!==73) throw 1;`;
    const result = await compile(source, options);
    expect(requiredPreparedEmission(result)?.units.sources.map((s) => s.file)).toContain("<activation-eval:0>.js");
    expect(() => runInNewContext(source)).not.toThrow();
    expect(instantiatePreparedArtifact(result).instance.exports.__module_init as () => void).not.toThrow();
  });
  it.each([
    ["var out;" + owner(body + "delete mark;"), "eval statement has no eval provider"],
    ["var out;eval=function(){};" + owner(body), 'assignment to undeclared identifier "eval"'],
  ])("declines the unowned program at strict preparation", async (source, reason) => {
    const result = await compile(source, options, undefined, "refuse");
    expect(result.success).toBe(false);
    expect(requiredPreparedEmission(result)).toBeUndefined();
    expect(result.errors.map((row) => row.message).join("\n")).toContain(reason);
  });
  it("authenticates the cooked text, issuing lane and exclusive source graph", () => {
    const entry = "var out;" + owner(body);
    const [row] = literalDynamicCodeTexts("test.js", entry, true);
    for (const [text, extra, optIn, valid] of [
      [row!.text, {}, true, true],
      [row!.text, {}, false, false],
      [row!.text, { "other.js": "var other=3;" }, true, false],
      [row!.text + "throw 1;", {}, true, false],
    ] as const) {
      const ast = analyzeMultiSource({ "test.js": entry, [row!.name]: text, ...extra }, "test.js", undefined, {
        allowJs: true,
      });
      const pairs = pairLiteralDynamicCodeSources(ast.entryFile, ast.sourceFiles, [row!], true);
      const run = () => verifyLiteralDynamicCodeSources(pairs, ast.sourceFiles, ast.entryFile, optIn);
      if (valid) {
        expect(run().calledSources.size).toBe(1);
        expect(() =>
          verifyLiteralDynamicCodeSources(pairs, [pairs[0]!.source, pairs[0]!.source], ast.entryFile, true),
        ).toThrow();
      } else expect(run).toThrow();
    }
  });
  it("uses the existing policy unless the standalone entry opts in", () => {
    expect(literalDynamicCodeTexts("test.js", "var out;" + owner(body))).toEqual([]);
  });
});
