// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { analyzeMultiSource } from "../src/checker/index.js";
import {
  literalDynamicCodeTexts,
  pairLiteralDynamicCodeSources,
  verifyLiteralDynamicCodeSources,
} from "../src/ir/eval/literal-dynamic-code.js";
import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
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
const run = (text: string) => "function run(){eval(" + JSON.stringify(text) + ");}";
const kinds = (s: string) => literalDynamicCodeTexts("test.js", s, true).map((x) => x.kind);
it.each([
  [
    "preserves a leading hashbang comment in the new lexical block",
    "var seen;var callbacks={observe:function(){seen=1;}};" +
      run("#!/usr/bin/env node\nlet a=1; callbacks.observe();") +
      "run();if(seen!==1)throw 1;",
  ],
  [
    "fresh escaping cells on repeated calls",
    "var slot,out;" +
      run("let v=slot; out=function(){return v};") +
      "slot=3;run();var first=out;slot=8;run();if(first()!==3 || out()!==8)throw 1;",
  ],
  [
    "invokes an actual caller-provided script function",
    "var out;var callbacks={observe:function(cb){out=cb();}};" +
      run("let v=21; callbacks.observe(function(){return v;});") +
      "run();if(out!==21)throw 1;",
  ],
  [
    "observes an ordinary method replacement by the evaluated code",
    "var callbacks={read:function(){return 1;}};" +
      run("let k=2; callbacks.read=function(){return k;};") +
      "run();if(callbacks.read()!==2)throw 1;",
  ],
  [
    "keeps a true global visible outside the cancelling block",
    "var f=17,out;" + run("{let f=4; {function f(){}}} out=f;") + "run();if(out!==17)throw 1;",
  ],

  [
    "keeps a store to a loop-head binding inside the text",
    "var out;" + run("let n=0; for(let i=0;i<3;i++){n=n+i;} out=n;") + "run();if(out!==3)throw 1;",
  ],
  [
    "keeps a store to a catch parameter inside the text",
    "var out;" + run("let n=1; try{throw 2}catch(e){e=n+e} out=n;") + "run();if(out!==1)throw 1;",
  ],
  [
    "keeps a store to a nested function's parameter inside the text",
    "var out;" + run("let n=(function(a){a=5;return a})(0); out=n;") + "run();if(out!==5)throw 1;",
  ],
  [
    "preserves normal exceptions across the called block",
    "var ok;var callbacks={observe:function(){throw 17;}};" +
      run("let v=21; callbacks.observe();") +
      "try{run();}catch(e){ok=e===17}if(!ok)throw 1;",
  ],
])("%s", async (_label, source) => {
  expect(() => runInNewContext(source)).not.toThrow();
  expect(kinds(source)).toEqual(["lexical-eval"]);
  const r = await compile(source, options);
  expect(r.errors).toEqual([]);
  expect(requiredPreparedEmission(r)?.units.sources.map((s) => s.file)).toContain("<lexical-eval:0>.js");
  expect(WebAssembly.Module.imports(new WebAssembly.Module(r.binary!))).toEqual([]);
  expect(instantiatePreparedArtifact(r).instance.exports.__module_init as () => void).not.toThrow();
});
it.each([
  "function run(_f){eval('let f=4;if(true)function f(){} else function _f(){}; callbacks.go();');}",
  "function run(){eval('let v;globalThis.eval=function(){};');}",
  "function run(){eval('export {};');}",
  "function run(){eval('import x from \"x\";');}",
  "function cb(){return cb.caller;}" + run("let v;cb();") + "run();",
  "function cb(){let {arguments:leak}=cb;return leak;}" + run("let v;cb();") + "run();",
  "function cb(k){return cb[k];}" + run("let v;cb();") + "run();",
  "function cb(){return cb['cal'+'ler'];}" + run("let v;cb();") + "run();",
  "function cb(k){return Object.getOwnPropertyDescriptor(cb,k);}" + run("let v;cb();") + "run();",
  "var out; function run(x){eval('let v=x; out=v');}",
  "var out; function enclosing(x){function run(){eval('let v=x; out=v');}run();}",
  "var out; function run(){eval('let v=arguments; out=v');}",
  "var out; function run(){eval('let v=this; out=v');}",
  "function run(){eval('let v; eval(v);');}",
  "function run(){eval('let v; Function(v)();');}",
  "function run(){eval('let v; {function seen(){}} callback(seen);');}",
  "var out;function run(){eval('let v=1; { let f; { function f(){} out=f; } }');}",
  "var out;function run(){eval('let v=1; if (true) out=unknown();');} eval=other;",
])("keeps the existing path when caller state or block homes are observable", (source) =>
  expect(kinds(source)).not.toContain("lexical-eval"),
);

it("preserves strict refusal when a callback captures an uninitialized lexical cell", async () => {
  const source =
    "var ok;var callbacks={observe:function(cb){try{cb();}catch(e){ok=e instanceof ReferenceError;}}};" +
    run("callbacks.observe(function(){v;}); let v=21;") +
    "run();if(!ok)throw 1;";
  expect(() => runInNewContext(source)).not.toThrow();
  const result = await compile(source, options, undefined, "refuse");
  expect(result.success).toBe(false);
  expect(requiredPreparedEmission(result)).toBeUndefined();
});

it("authenticates the called block independently of the caller function's parameter count", () => {
  const entry = "var cb={go:function(){}};function run(unused){eval('let x=1;cb.go();')}run(9);";
  const [row] = literalDynamicCodeTexts("test.js", entry, true);
  expect(row?.kind).toBe("lexical-eval");
  const ast = analyzeMultiSource({ "test.js": entry, [row!.name]: row!.text }, "test.js", undefined, { allowJs: true });
  const pairs = pairLiteralDynamicCodeSources(ast.entryFile, ast.sourceFiles, [row!], true);
  const receipt = verifyLiteralDynamicCodeSources(pairs, ast.sourceFiles, ast.entryFile, true);
  expect(receipt.calledSources.has(pairs[0]!.source)).toBe(true);
  expect(receipt.callerEvalFunctions.size).toBe(0);
  expect(() =>
    verifyLiteralDynamicCodeSources([{ ...pairs[0]!, kind: "activation-eval" }], ast.sourceFiles, ast.entryFile, true),
  ).toThrow();
});
