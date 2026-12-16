// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import assert from "node:assert/strict";
import { it } from "vitest";
import { runInNewContext } from "node:vm";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";

function hash(text: string): number {
  let bits = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) bits = Math.imul(bits ^ text.charCodeAt(i), 0x01000193);
  return bits & 0x7fffffff;
}
it("compares colliding canonical keys by value after testing their cached hashes", async () => {
  assert.equal(hash("uwxqzevt"), hash("rlttrteo"));
  const source = [
    "function get(o,k) { return o[k]; }",
    "function owns(o,k) { return Object.prototype.hasOwnProperty.call(o,k); }",
    "function join(left,right) { return left + right; }",
    'var left = join("uwxq","zevt"), right = join("rltt","rteo");',
    "var access = 0;",
    "var proto = { uwxqzevt: 3 };",
    "var o = Object.create(proto);",
    'Object.defineProperty(o, "uwxqzevt", { configurable:true, get:function() { access += this === o ? 1 : 100; return 6; } });',
    "o[right] = 8;",
    'var out = String(get(o,left)) + ":" + String(get(o,right)) + ":" + String(access);',
    'out += ":" + String(owns(o,left)) + ":" + String(owns(o,right));',
    "delete o[left];",
    'out += ":" + String(get(o,left)) + ":" + String(get(o,right)) + ":" + String(owns(o,left));',
    'out += ":" + String(get(o,join("missing","-key"))) + ":" + String(access);',
  ].join("\n");
  const expected = runInNewContext(source + "\nout;");
  const result = await compile(source + "\nif (out !== " + JSON.stringify(expected) + ") throw 1;", {
    fileName: "property-hash-differential.js",
    allowJs: true,
    scriptGoal: true,
    backend: "wasmgc",
    target: "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    deferTopLevelInit: true,
    skipSemanticDiagnostics: true,
    optimize: false,
    sourceMap: false,
  });
  assert.deepEqual(result.errors, []);
  assert.ok(requiredPreparedEmission(result));
  assert.deepEqual(requiredPreparedAbortBodies(result), []);
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(result.binary)), []);
  assert.doesNotThrow(() => instantiatePreparedArtifact(result).instance.exports.__module_init());
});
