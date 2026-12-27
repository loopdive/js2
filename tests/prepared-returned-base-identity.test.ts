// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { runnerOptions } from "./helpers/prepared-node-agreement.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const script = `
  "use strict";
  var output = "", calls = 0, reads = 0;
  function note(v) { output += "|" + v; }
  function checkResult(factory, input) {
    var result = factory.build(input);
    if (result.mark) note("present");
    return result === input;
  }
  // Include a builtin call and numeric consumer to exercise the shared Prepared property pass.
  function append(list) { return list.push(1); }
  var values = []; note(append(values)); note(values.length + 2);
  var object = {};
  var factory = { build: function(x) { calls++; return x; } };
  Object.defineProperty(object, "mark", {get: function() {
    reads++;
    if (reads === 1) factory.build = function(x) { calls++; return {mark:false}; };
    return true;
  }});
  note(checkResult(factory, object)); note(checkResult(factory, object));
  factory.build = function(x) { calls++; return x; };
  note(checkResult(factory, NaN)); note(checkResult(factory, -0));
  factory.build = function(x) { calls++; return "ab" + x.charAt(2); };
  note(checkResult(factory, "abc")); note(checkResult(factory, "xyz"));
  Object.defineProperty(factory, "build", {get: function() {
    reads++;
    return function() { calls++; return object; };
  }});
  note(checkResult(factory, object));
  note(calls); note(reads);
`;

it("guards identity after a property test on a call result and preserves primitive equality", async () => {
  const expected = runInNewContext(script + "\noutput;");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileAfterRpc(
      script + "\nif(output!==" + JSON.stringify(expected) + ") throw 1;",
      runnerOptions(),
    );
    expect(result.errors.filter((e) => e.severity !== "warning")).toEqual([]);
    expect(requiredPreparedEmission(result)).toBeDefined();
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = structuredClone(lastEmitted(spy)!);
    const check = mod.functions.find((fn) => fn.name === "checkResult");
    if (!check) throw Error("missing comparison");
    const strict = mod.functions.findIndex((fn) => fn.name === "__js_strict_eq");
    const at = check.body.findIndex((op) => {
      if (op.op !== "if") return false;
      const fallback = op.else?.at(-1);
      return fallback?.op === "call" && absoluteFuncIndex(mod, fallback.funcIdx) === strict;
    });
    const branch = check.body[at];
    if (branch?.op !== "if" || !branch.else) throw Error("missing inline primitive fallback");
    expect(check.body[at - 1]?.op).toBe("ref.test");
    expect(check.body[at - 2]).toEqual(branch.else[0]);
    expect(branch.else.map((o) => o.op)).toEqual(["local.get", "local.get", "call"]);
    const hit: string[] = [];
    walkInstructionDag(branch.then, (op) => hit.push(op.op));
    expect(hit).toContain("ref.eq");
    expect(hit).not.toContain("call");
    branch.then.unshift(...counter(mod, "guarded"));
    branch.else.unshift(...counter(mod, "generic"));
    const wasm = new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
    const exports = new WebAssembly.Instance(wasm).exports;
    (exports.__module_init as () => void)();
    expect((exports.guarded as WebAssembly.Global).value).toBe(3);
    expect((exports.generic as WebAssembly.Global).value).toBe(4);
  } finally {
    spy.mockRestore();
  }
}, 120_000);
