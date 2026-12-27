// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it, vi } from "vitest";
import * as binary from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { WasmModule } from "../src/ir/types.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { freshRealmOut, runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

// Script goal keeps the third store sloppy. Keep the wrapper prototypes live so
// the strict fallback must check for inherited properties before throwing.
const source = `
  var out = "", builtins = Object, marker = {};
  function note(x) { out += "|" + x; }
  function left(x) { note("L"); return x; }
  function right(x) { note("R"); return x; }
  function putAlpha(x, v) { "use strict"; return left(x).alpha = right(v); }
  function putBeta(x, v) { "use strict"; return left(x).beta = right(v); }
  function putLoose(x, v) { return left(x).alpha = right(v); }
  function create(x) { return builtins.create(x); }
  function readTag(x) { return x.tag; }
  Object.defineProperty(String.prototype, "tag", { get: function() { return 11; } });
  Object.defineProperty(Number.prototype, "tag", { get: function() { return 12; } });
  Object.defineProperty(Boolean.prototype, "tag", { get: function() { return 13; } });
  note(readTag(new String("s"))); note(readTag(1)); note(readTag(true));

  var parent = {}, child = create(parent);
  note(putAlpha(child, 1)); note(child.alpha);
  try { putAlpha(null, 2); } catch (e) { note(e instanceof TypeError); note(e.message); }
  try { putBeta(null, 3); } catch (e) { note(e instanceof TypeError); note(e.message); }
  try { putBeta(5, 4); } catch (e) { note(e instanceof TypeError); }
  note(putLoose(5, 5));
  Object.defineProperty(parent, "beta", { configurable: true, set: function(v) {
    note(this === child); note(v);
    try { putAlpha(void 0, 6); } catch (e) { note(e.message); }
    throw marker;
  }});
  try { putBeta(child, 7); } catch (e) { note(e === marker); }
  delete parent.beta;
  note(putBeta(child, 8)); note(child.beta);
`;

function outlinedCalls(mod: WasmModule, caller: string) {
  const fn = mod.functions.find((f) => f.name === caller);
  if (!fn) throw new Error("Missing compiled function " + caller);
  const calls = new Set<number>();
  walkInstructionDag(fn.body, (op) => {
    if (op.op !== "call") return;
    const target = absoluteFuncIndex(mod, op.funcIdx);
    if (mod.functions[target]!.name.startsWith("__cold_write_")) calls.add(target);
  });
  return calls;
}

it("shares the executed write fallback while preserving evaluation order, distinct errors and reentry", async () => {
  const expected = freshRealmOut(source);
  const emission = vi.spyOn(binary, "emitBinary");
  try {
    const script = source + "\nif (out !== " + JSON.stringify(expected) + ") throw 910;";
    expect(await runPrepared(script, runnerOptions())).toBe("returned");

    const captured = emission.mock.calls.at(-1)?.[0];
    if (!captured) throw new Error("Missing Wasm emission");
    const mod = structuredClone(captured);
    const beta = outlinedCalls(mod, "putBeta");
    const shared = [...outlinedCalls(mod, "putAlpha")].filter((target) => beta.has(target));
    expect(shared.length).toBeGreaterThan(0);

    // A trap in the copy cannot be caught by the JavaScript catch clauses.
    // This distinguishes an executed shared arm from a dead helper declaration.
    for (const index of shared) mod.functions[index]!.body.unshift({ op: "unreachable" });
    const wasm = new WebAssembly.Module(Uint8Array.from(binary.emitBinary(mod)));
    const instance = new WebAssembly.Instance(wasm);
    expect(() => (instance.exports.__module_init as () => void)()).toThrow(/unreachable/);
  } finally {
    emission.mockRestore();
  }
}, 180_000);
