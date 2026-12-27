// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { createHash } from "node:crypto";
import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import {
  collectPropertyReadProfile,
  type PropertyReadProfiling,
} from "../src/backend/wasmgc/program/property-read-profile.js";
import * as binaryEmitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "../src/emit/resolve-layout.js";
import type { WasmModule } from "../src/ir/types.js";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { lastEmitted } from "./helpers/emitted-module.js";

// Primitive reads keep the general property-read continuation available.
// A wide prototype and repeated receiver reads select the typed receiver path.
const source = `
  "use strict";
  function readTag(v) { return v.tag; }
  Object.defineProperty(Number.prototype, "tag", { get: function() { return 1; } });
  Object.defineProperty(String.prototype, "tag", { get: function() { return 2; } });
  Object.defineProperty(Boolean.prototype, "tag", { get: function() { return 3; } });
  if (readTag(1) !== 1 || readTag("x") !== 2 || readTag(true) !== 3 || readTag(new String("x")) !== 2) throw 71;

  var a = {name: "a"}, b = {name: "a"};
  function Checker(x) { this.value = x; this.i = 0; this.next = 1; }
  var proto = Checker.prototype;
  ${Array.from({ length: 132 }, (_, i) => `proto.field${i} = ${i};`).join("\n")}
  proto.touch = function() {
    return this.value === this.value && this.i === this.i && this.next === this.next &&
      this.same === this.same && this.branch === this.branch && this.probe === this.probe;
  };
  proto.matches = function(v) {
    if (this.value === v) return true;
    return false;
  };
  proto.accept = function(v) { if (this.matches(v)) return 1; return 0; };
  proto.same = function(v) {
    if (this.value === v.token) return true;
    else return false;
  };
  proto.branch = function(v) { if (this.same(v)) return 1; return 0; };
  proto.probe = function(v) { return this.same(v); };

  function exercise() {
    var p = new Checker(a), other = {token: a}, sum = 0, reads = 0;
    if (!p.touch()) throw 56;
    var q = new Checker(a);
    if (!q.accept(a) || q.accept(b)) throw 61;
    q.value = -0;
    if (!q.accept(0)) throw 62;
    q.value = NaN;
    if (q.accept(NaN)) throw 63;
    q.value = "value";
    if (!q.accept("val" + "ue")) throw 64;
    var seen = 0;
    Object.defineProperty(q, "value", {get: function() { seen++; return a; }});
    if (q.accept(b) || !q.accept(a) || seen !== 2) throw 65;
    for (var i = 0; i < 128; i++) sum += p.branch(other);
    if (p.probe(other) !== true) throw 57;
    Object.defineProperty(other, "token", {get: function() { reads++; return b; }});
    sum += p.branch(other);
    p.same = function() { return "nonempty"; };
    sum += p.branch(other);
    if (p.probe(other) !== "nonempty") throw 58;
    p.same = function() { return 0; };
    sum += p.branch(other);
    if (p.probe(other) !== 0) throw 59;
    return sum * 10 + reads;
  }
`;

// The wrapper has a copy of the token read as well as a checked miss.
// A profile of the out-of-line method alone would miss the hot branch.
function predicateCopy(mod: WasmModule) {
  const types = indexPhysicalTypes(mod.types).entries;
  const getter = mod.functions.findIndex((fn) => fn.name === "__get_with_property_read_base");
  const identity = mod.functions.findIndex((fn) => fn.name === "__same_read_object");
  const inlined = mod.functions.filter((fn) => fn.name.endsWith("__truth__views"));
  expect(inlined).toHaveLength(2);
  const copies = inlined.map((fn) => {
    let read = false,
      compare = false,
      counters = 0;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "call") {
        const target = absoluteFuncIndex(mod, op.funcIdx);
        if (target === getter) read = true;
        if (target === identity) compare = true;
      }
      if (op.op !== "array.set") return;
      const type = types[op.typeIdx]?.definition;
      if (type?.kind === "array" && type.name === "PropertyReadCounts") counters++;
    });
    return { body: fn.body, read, compare, counters };
  });
  // Only matches(v) has a plain parameter on the right. The other
  // predicate reads v.token, which already qualified before this change.
  expect(copies.some((copy) => copy.compare && !copy.read)).toBe(true);
  const token = copies.find((copy) => copy.read);
  if (!token) throw new Error("Missing inlined predicate with a residual property read");
  return token;
}

/** (#8757) `source` whose callers of a predicate have locals that begin after the receiver's last use. */
const withLaterLocals = [
  ["proto.accept", "matches"],
  ["proto.branch", "same"],
].reduce((text, [method, predicate]) => {
  const short = `${method} = function(v) { if (this.${predicate}(v)) return 1; return 0; };`;
  if (!text.includes(short)) throw new Error(`Missing ${method}`);
  return text.replace(
    short,
    `${method} = function(v) {
      var m = this.${predicate}(v); var o = {n: v}; var q = o.n; var e = {n: q}; var g = e.n;
      if (m) return g === q ? 1 : 2; return 0;
    };`,
  );
}, source);

async function build(propertyReadProfiling?: PropertyReadProfiling, checker = source) {
  await new Promise<void>((ready) => setImmediate(ready));
  const emission = vi.spyOn(binaryEmitter, "emitBinary");
  try {
    const result = await compileMulti(
      {
        "checker.mjs": checker + "\nexport function run() { return exercise(); }",
        "driver.ts": 'import { run } from "./checker.mjs"; export function test(): number { return +run(); }',
      },
      "driver.ts",
      {
        backend: "wasmgc",
        target: "standalone",
        wholeProgram: { kind: "prepared-program-required", version: 1 },
        allowJs: true,
        sourceMap: false,
        optimize: false,
        emitWat: false,
        skipSemanticDiagnostics: true,
        deferTopLevelInit: true,
        ...(propertyReadProfiling && { propertyReadProfiling }),
      },
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(result.binary);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const instance = new WebAssembly.Instance(mod);
    (instance.exports.__module_init as () => void)();
    const actual = (instance.exports.test as () => number)();
    const captured = lastEmitted(emission);
    if (!captured) throw new Error("Missing prepared Wasm emission");
    return {
      instance,
      actual,
      copy: predicateCopy(captured),
      digest: createHash("sha256").update(result.binary).digest("hex"),
    };
  } finally {
    emission.mockRestore();
  }
}

it("trains the copied predicate read separately and preserves getter and method misses on replay", async () => {
  const expected = runInNewContext(source + "\nexercise();");
  const plain = await build();
  const training = await build({ mode: "instrument" });
  const profile = collectPropertyReadProfile(training.instance);
  expect(profile.moduleSha256).toBe(plain.digest);
  expect(plain.copy.counters).toBe(0);
  expect(training.copy.counters).toBeGreaterThanOrEqual(2);
  // The branch makes 128 data reads and one accessor read. The first
  // data read may also miss a cold probe. The escaping value call
  // separately executes the same source read on the original method body.
  expect(profile.sites.some(([reads, hits]) => reads === 129 && (hits === 127 || hits === 128))).toBe(true);
  expect(profile.sites).toContainEqual([1, 1]);
  const replay = await build({ mode: "use", profile });
  expect(replay.copy.counters).toBe(0);
  expect(replay.copy.body).not.toEqual(plain.copy.body);
  expect(Object.keys(replay.instance.exports)).toEqual(Object.keys(plain.instance.exports));
  expect([plain.actual, training.actual, replay.actual]).toEqual([expected, expected, expected]);
}, 180_000);

it("keeps both copied predicates where the callers' later locals can take over the receiver's slot", async () => {
  const { actual } = await build(undefined, withLaterLocals);
  expect(actual).toBe(runInNewContext(withLaterLocals + "\nexercise();"));
}, 180_000);
