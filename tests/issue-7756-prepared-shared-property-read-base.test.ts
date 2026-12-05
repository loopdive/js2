// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";

async function run(source: string) {
  const expected = runInNewContext(`${source}\nout;`);
  const result = await compile(`${source}\nif (out !== ${JSON.stringify(expected)}) throw 1;`, {
    backend: "wasmgc",
    target: "standalone",
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    fileName: "test.js",
    allowJs: true,
    scriptGoal: true,
    emitWat: true,
    sourceMap: false,
    optimize: false,
    skipSemanticDiagnostics: true,
    deferTopLevelInit: true,
  });
  expect(result.errors.map((error) => error.message)).toEqual([]);
  expect(requiredPreparedEmission(result)).toBeDefined();
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  expect(WebAssembly.Module.imports(new WebAssembly.Module(result.binary))).toEqual([]);
  const initialize = instantiatePreparedArtifact(result).instance.exports.__module_init as () => void;
  expect(() => initialize()).not.toThrow();
  return result.wat!.split(/^ {2}\(func /m).slice(1);
}

it("uses one cold base helper for multiple keys and preserves the receiver and per-key errors", async () => {
  const functions = await run(`
    function readLeft(value) { return value.left; }
    function readRight(value) { return value.right; }
    function readLength(value) { return value.length; }
    function readIndex(value) { return value[0]; }
    var input = {left:4,right:8,0:'first'};
    Object.defineProperty(Number.prototype, 'left', {
      configurable:true, get:function() { 'use strict'; return typeof this === 'number' ? this : -10; }
    });
    Object.defineProperty(String.prototype, 'right', {
      configurable:true, get:function() { 'use strict'; return typeof this === 'string' ? this : 'bad'; }
    });
    Object.defineProperty(Boolean.prototype, 'right', {
      configurable:true, get:function() { 'use strict'; return typeof this === 'boolean' ? 'real' : 'bad'; }
    });
    var callable = function() {};
    callable.left = 12;
    var out = String(readLeft(input)) + ':' + readRight(input) + ':' + readLeft(9) + ':' + readRight('str') +
      ':' + readRight(true) + ':' + readLeft(callable) + ':' + readLength('str') + ':' + readIndex(input);
    Object.defineProperty(Number.prototype, 'left', { value:'later' });
    out += ':' + readLeft(9);
    try { readLeft(null); } catch (e) { out += ':' + e.name + ':' + e.message; }
    try { readRight(undefined); } catch (e) { out += ':' + e.name + ':' + e.message; }
  `);
  const functionNamed = (name: string) => functions.find((body) => body.startsWith(`$${name} `))!;
  const helper = functionNamed("__property_read_base");
  expect(helper).toBeDefined();
  expect(functions.filter((body) => body.startsWith("$__property_read_base "))).toHaveLength(1);
  const fused = functionNamed("__get_with_property_read_base");
  expect(fused).toBeDefined();
  const normalize = new RegExp(`call ${functions.indexOf(helper)}\\s*$`, "m");
  const fusedCall = new RegExp(`call ${functions.indexOf(fused)}\\s*$`, "m");
  expect(fused).toMatch(normalize);
  const tableRead = String.raw`global\.get (\d+)\s+local\.get 2\s+array\.get (\d+)`;
  expect(fused).toMatch(
    new RegExp(
      String.raw`${tableRead}\s+global\.get \1\s+local\.get 2\s+i32\.const 1\s+i32\.add\s+array\.get \2\s+${normalize.source}`,
      "m",
    ),
  );
  for (const name of ["readLeft", "readRight"]) {
    const body = functionNamed(name);
    expect(body).toMatch(fusedCall);
    expect(body).not.toMatch(normalize);
  }
  for (const name of ["readLength", "readIndex"]) {
    const body = functionNamed(name);
    expect(body).not.toMatch(fusedCall);
    expect(body).not.toMatch(normalize);
  }
});

it("emits no shared helper for a proven ordinary receiver", async () => {
  const functions = await run(`Object.prototype.extra = 17; var out = String(({probe:3}).probe);`);
  expect(functions.some((body) => body.startsWith("$__property_read_base "))).toBe(false);
  expect(functions.some((body) => body.startsWith("$__get_with_property_read_base "))).toBe(false);
});

it("retains the primitive receiver for narrow and wide BigInt prototype getters", async () => {
  const functions = await run(`
    function readExtra(value) { return value.extra; }
    Object.defineProperty(BigInt.prototype, "extra", {
      get: function () { "use strict"; return typeof this === "bigint" ? 9 : -1; }
    });
    Object.prototype.extra = 3;
    var out = readExtra(BigInt("18446744073709551616")) + ":" + readExtra(BigInt("0")) + ":" +
      readExtra({}) + ":" + readExtra(true);
  `);
  expect(functions.some((body) => body.startsWith("$__property_read_base "))).toBe(true);
});
