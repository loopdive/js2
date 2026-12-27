// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import { compileMulti, requiredPreparedAbortBodies } from "../src/test262/test262-prepared-entry.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const scan = "function scan(r,s){runs++;return r.test(s)?1:0}";
const words = 'var r=new RegExp((0,"^(?:w0z|w1z|w2z|w3z|w4z|w5z|w6z|w7z)$"));';
const entries = {
  indexedExec: words + 'var m=r.exec("w0z");return (m[0]==="w0z"?100:0) + +m.index + +m.length;',
  indexedOffset: words + 'r.lastIndex=42;return scan(r,"@w0z!".slice(1,4))*100+r.lastIndex;',
  indexedCollision: words + 'r.lastIndex=-1;return scan(r,"w9z")*100+r.lastIndex;',
  indexedUnicode: 'var r=new RegExp((0,"^(?:a|é)$"));return scan(r,"é");',
  indexedEmpty: 'var r=new RegExp((0,"^(?:|a|a|b|c|d|e|)$"));return scan(r,"");',
  indexedOverride: words + 'r.exec=function(){n++;return null};return scan(r,"w0z")*100+n;',
  indexedTestOverride: words + 'r.test=function(){n++;return true};return scan(r,"w9z")*100+n;',
  indexedCoercion:
    words +
    'var v={};v["valueOf"]=function(){n++;throw 37};r.lastIndex=v;try{return scan(r,"w0z")}catch(e){return n*100+ +e}',
  indexedFlags: 'var r=new RegExp((0,"^(?:w0z|w1z)$"),"g");r.lastIndex=1;return scan(r,"w0z")*100+r.lastIndex;',

  parser:
    'var p={keywords:/a/};function readWord(){var word="a";return p.keywords.test(word)?1:0}var v=readWord();p.keywords.test=function(){n++;return false};return v*100+readWord()*10+n;',
  receiverGetter:
    'var p={};Object.defineProperty(p,"keywords",{get:function(){n++;return /a/}});var word="a";return (p.keywords.test(word)?100:0)+n;',
  calleeMutatesArgument:
    'var r=/a/;var word="b";Object.defineProperty(r,"test",{get:function(){n++;word="a";return RegExp.prototype.test}});return (r.test(word)?100:0)+n;',
  deleteTest:
    'var r=/a/;var first=scan(r,"a");Object.prototype.test=function(){n++;return false};delete RegExp.prototype.test;return first*100+scan(r,"a")*10+n;',
  postWrite:
    'var r=/a/;var first=scan(r,"a");RegExp.prototype.exec=function(){n++;return null};return first*100+scan(r,"a")*10+n;',
  globalIndex: 'var r=/a/g; r.lastIndex=1; var v=scan(r,"ba");return v*100+r.lastIndex*10+scan(r,"ba")+r.lastIndex;',
  argument:
    'var r=/a/;function change(){n++;r.test=function(){n+=10;return false};return "a"}return (r.test(change())?100:0)+scan(r,"a")*20+n;',
  indexObject:
    'var r=/a/g;var v={};v["valueOf"]=function(){n++;return 1};r.lastIndex=v;return scan(r,"ba")*100+n*10+r.lastIndex;',
};

it("tests the live RegExp directly where its methods are the realm's, and keeps original effects on a miss", async () => {
  const cases = Object.entries(entries);
  const source =
    "var runs=0;\n" +
    scan +
    "\n" +
    cases.map(([name, body]) => "export function " + name + "():number {var n=0;" + body + "}").join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileMulti({ "driver.ts": source }, "driver.ts", {
      backend: "wasmgc",
      target: "standalone",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
      allowJs: true,
      optimize: false,
      sourceMap: false,
      skipSemanticDiagnostics: true,
      deferTopLevelInit: true,
    });
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const captured = lastEmitted(spy);
    if (!captured) throw new Error("Missing Wasm emission");
    const mod = structuredClone(captured);
    const probe = mod.functions.find((fn) => fn.name.endsWith("source-objects:js.object.try-regexp-test"));
    const block = probe?.body[0];
    if (!probe || block?.op !== "block") throw new Error("Missing the guarded RegExp path");
    expect(
      block.body.some(
        (op) => op.op === "call" && mod.functions[absoluteFuncIndex(mod, op.funcIdx)]!.name === "__realm_regexp_match",
      ),
    ).toBe(true);
    const lastIndexProbe = block.body.find((op) => op.op === "block" && op.blockType.kind === "val");
    if (lastIndexProbe?.op !== "block") throw new Error("Missing hinted lastIndex lookup");
    const direct = lastIndexProbe.body[0];
    expect(direct?.op === "block" && direct.body.some((op) => op.op === "array.get")).toBe(true);
    const fallback = lastIndexProbe.body.at(-1);
    expect(
      fallback?.op === "call" &&
        mod.functions[absoluteFuncIndex(mod, fallback.funcIdx)]!.name === "__ordinary_object_findOwn",
    ).toBe(true);
    block.body.splice(-1, 0, ...counter(mod, "regexpHits"));
    probe.body.splice(1, 0, ...counter(mod, "regexpMisses"));
    const method = mod.functions.find((fn) => fn.name.endsWith("source-objects:js.object.own-regexp-method"));
    method!.body.splice(1, 0, ...counter(mod, "otherMethods"));
    for (const name of ["__regexp_indexed_test", "__realm_regexp_match", "__regex_search"]) {
      const fn = mod.functions.find((fn) => fn.name === name);
      if (!fn) throw new Error("Missing " + name);
      fn.body.unshift(...counter(mod, name + "Hits"));
    }
    const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
    expect(WebAssembly.Module.imports(wasm)).toEqual([]);
    for (const [name, body] of cases) {
      const expected = runInNewContext("var runs=0;" + scan + ";(function(){var n=0;" + body + "})()");
      const { exports } = new WebAssembly.Instance(wasm);
      (exports.__module_init as () => void)();
      expect((exports[name] as () => number)(), name).toBe(expected);
      const counts = ["__regexp_indexed_test", "__realm_regexp_match", "__regex_search"].map(
        (fn) => (exports[fn + "Hits"] as WebAssembly.Global).value,
      );
      if (["indexedOffset", "indexedCollision", "indexedEmpty"].includes(name)) expect(counts, name).toEqual([1, 0, 0]);
      else if (name === "indexedExec") expect(counts, name).toEqual([1, 0, 1]);
      else if (name === "indexedUnicode") expect(counts, name).toEqual([0, 1, 1]);
      else if (name.startsWith("indexed")) expect(counts[0], name).toBe(0);
      const hits = (exports.regexpHits as WebAssembly.Global).value;
      const misses = (exports.regexpMisses as WebAssembly.Global).value;
      const others = (exports.otherMethods as WebAssembly.Global).value;
      if (name === "parser" || name === "postWrite" || name === "deleteTest")
        expect([hits, misses, others]).toEqual([1, 1, 0]);
      if (name === "receiverGetter") expect([hits, misses, others]).toEqual([1, 0, 0]);
      if (name === "argument") expect([hits, misses, others]).toEqual([0, 2, 0]);
      if (name === "indexObject") expect([hits, misses, others]).toEqual([0, 1, 0]);
    }
  } finally {
    spy.mockRestore();
  }
}, 120_000);
