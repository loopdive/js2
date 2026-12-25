// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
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
  const r = await compile(source, options);
  expect(r.errors).toEqual([]);
  expect(requiredPreparedEmission(r)?.units.sources.map((s) => s.file)).toEqual(["test.js"]);
  expect(WebAssembly.Module.imports(new WebAssembly.Module(r.binary!))).toEqual([]);
  expect(instantiatePreparedArtifact(r).instance.exports.__module_init as () => void).not.toThrow();
});
it("throws for a callback that reads an uninitialized lexical binding", async () => {
  const source =
    "var ok;var callbacks={observe:function(cb){try{cb();}catch(e){ok=e instanceof ReferenceError;}}};" +
    run("callbacks.observe(function(){v;}); let v=21;") +
    "run();if(!ok)throw 1;";
  expect(() => runInNewContext(source)).not.toThrow();
  const result = await compile(source, options);
  expect(result.success).toBe(true);
  expect(instantiatePreparedArtifact(result).instance.exports.__module_init as () => void).not.toThrow();
});
