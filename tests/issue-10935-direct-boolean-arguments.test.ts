// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { laneOptions } from "./helpers/backend-parity.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { watCallTargets, watFunction, watFunctionNames } from "./helpers/wat-functions.js";

// The last two flags of mixed and reassigned also escape or change.
const source = `"use strict";
var reads = 0;
function inFile(n) { reads++; return n.js; }
function observed(n, include, force) {
  if (this !== undefined && this !== box) throw 6;
  if (force || include) return arguments.length;
  return this === box ? n.kind : 0;
}
function flags(n, include, force) {
  if (n.kind >= 0 && n.kind <= 166) return 0;
  if (force || include && inFile(n)) return n.cache | 8;
  return n.cache;
}
function mixed(n, include, force) {
  if (n.kind >= 0 && n.kind <= 166) return 0;
  if (force || include && inFile(n)) return include;
  return n.cache;
}
function reassigned(n, include, force) {
  if (n.kind < 170) force = n.js;
  if (force || include && inFile(n)) return n.cache | 8;
  return n.cache;
}
function changed(n) { return reassigned(n, n.kind > 170, void 0); }
function compared(n) { return flags(n, n.kind > 170, void 0); }
function retained(n) { return mixed(n, n.kind > 170, void 0); }
var a = { kind: 173, js: true, cache: 1 }, b = { kind: 169, js: true, cache: 2 };
var box = { worker: flags, observed: observed };
var token = { kind: 166 };
if (observed(token, false, void 0) !== 0 || box.observed(token, false) !== 166 ||
    observed(token, true) !== 2 || box.observed(token, true, undefined) !== 3) throw 7;
if (compared(a) !== 9 || compared(b) !== 2 || flags(a, true) !== 9 || reads !== 2) throw 1;
if (box.worker(a, 0, {}) !== 9 || box.worker(a, {}) !== 9 || box.worker(a) !== 1 ||
    box.worker(a, "", undefined) !== 1 || reads !== 3) throw 2;
if (retained(a) !== true || mixed(a, a) !== a || mixed(a, 0, true) !== 0 ||
    mixed(a, undefined, true) !== undefined) throw 3;
if (changed(a) !== 9 || changed(b) !== 10) throw 4;
function tail(n, include, force) {
  if (force) return 7;
  if (!include) return 5;
  if (n === 0) return 3;
  return cycle.worker(n - 1, true, undefined);
}
function start(n) { return tail(n, n > 0, void 0); }
var cycle = { worker: tail, start: start };
if (cycle.start(2) !== 3) throw 5;
var out = reads;
`;

it.each(["wasmgc", "linear"] as const)(
  "keeps the dynamic flags entry on %s",
  async (backend) => {
    // Only the compiled program needs to handle deep strict tail recursion.
    const check = `if (out !== ${freshRealmOut(source)} || cycle.worker(100000, true, void 0) !== 3) throw 6;`;
    const result = await compileAfterRpc(source + check, {
      ...runnerOptions(),
      ...laneOptions(backend),
      emitWat: true,
    });
    expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
    const { instance } = instantiatePreparedArtifact(result);
    (instance.exports.__module_init as () => void)();

    const calls = (name: string) => watCallTargets(result.wat!, watFunction(result.wat!, name));
    expect(calls("retained").slice(-3)).toEqual(["__box_boolean", "__js_undefined", "mixed"]);
    expect(calls("changed").slice(-3)).toEqual(["__box_boolean", "__js_undefined", "reassigned"]);
    const names = watFunctionNames(result.wat!);
    expect(names).toContain("tail__bits");
    expect(names).not.toContain("reassigned__bits");
    expect(names).not.toContain("mixed__bits");
    expect(calls("flags__value")).toContain("flags");
    expect(calls("flags")).toContain("flags__bits");
    const direct = calls("compared");
    expect(direct).toContain("flags__bits");
    expect(direct).not.toContain("__box_boolean");
    expect(direct).not.toContain("__js_undefined");
  },
  120_000,
);
