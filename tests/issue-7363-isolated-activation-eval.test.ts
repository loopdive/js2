// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { describe, expect, it } from "vitest";
import { runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";
import { compile, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";

const owner = (text: string) => `(function(){eval(${JSON.stringify(text)})})();`;
const body = "{ function mark() { return 73; } } out = mark;";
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
      const result = await compile(source, options);
      expect(requiredPreparedEmission(result)?.units.sources.map((s) => s.file)).toEqual(["test.js"]);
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
    ["colliding var initializer", "var out=7;var out;" + owner(body)],
    ["replaced eval (#9226)", "var out;eval=function(){};" + owner(body) + "if(out!==undefined)throw 1;"],
    ...["out=this;", "out=unknown;", "out();", "out=mark.caller;", "let x=1;", "var x = new.target;"].map((s) => [
      s,
      "var out;" + owner(body + s),
    ]),
  ])("throws exactly when Node does: %s", async (_label, source) => {
    let node = "returned";
    try {
      runInNewContext(source!);
    } catch {
      node = "threw";
    }
    expect(await runPreparedScript(source!, "test.js", TEST262_SCRIPT)).toBe(node);
  });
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
    const result = await compile(source, options);
    expect(result.errors).toEqual([]);
    expect(requiredPreparedEmission(result)?.units.sources.map((s) => s.file)).toEqual(["test.js"]);
    expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary!))).toEqual([]);
    expect(instantiatePreparedArtifact(result).instance.exports.__module_init as () => void).not.toThrow();
  });
  it("keeps an outer lexical binding distinct from the fresh eval var", async () => {
    const source = `let mark = 11;var out;${owner(body)} if (mark!==11 || out()!==73) throw 1;`;
    const result = await compile(source, options);
    expect(requiredPreparedEmission(result)?.units.sources.map((s) => s.file)).toEqual(["test.js"]);
    expect(() => runInNewContext(source)).not.toThrow();
    expect(instantiatePreparedArtifact(result).instance.exports.__module_init as () => void).not.toThrow();
  });
  it.each([["var out;" + owner(body + "delete mark;"), "eval statement has no eval provider"]])(
    "declines the unowned program at strict preparation",
    async (source, reason) => {
      const result = await compile(source, options, undefined, "refuse");
      expect(result.success).toBe(false);
      expect(requiredPreparedEmission(result)).toBeUndefined();
      expect(result.errors.map((row) => row.message).join("\n")).toContain(reason);
    },
  );
});
