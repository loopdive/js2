// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../src/wasm/physical/type-layout.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { counter } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const cases = [
  "private inputs and branch results",
  "missing, undefined and Boolean arguments on a miss",
  "falsy number escapes",
  "empty string escapes",
  "truthy object keeps identity",
  "truthy string escapes",
  "replacement returns arbitrary values in a branch chain",
  "throwing getter prevents argument evaluation",
  "throwing replacement after argument reentry",
  "getter returns original method before the argument shadows it",
  "public alias receives extras and returns a Boolean",
];

const subject = `
var Gate = function() { this.count = 0; this.trace = 0; this.saved = null; };
var methods = Gate.prototype;
methods.tick = function() { this.count++; };
methods.advance = function(skip) { if (!skip) this.tick(); };
methods.accept = function(flag) {
  if (arguments.length > 1) {
    if (arguments.length !== 2 || arguments[1] !== this) throw 79;
    this.trace++;
  }
  if (flag) { this.advance(); return true; }
  return false;
};
methods.choose = function() {
  if ((this.accept(true) && this.accept(false)) || this.accept()) return 1;
  return 0;
};
function change(item) {
  item.trace = item.trace * 10 + 2;
  delete item.accept;
  item.advance();
  item.accept = function() { throw 74; };
  return true;
}
methods.expose = function() {
  var answer = this.accept(change(this));
  if (answer && this.count > 0) this.advance();
  this.saved = answer;
};
function witness(mode, value) {
  /** @type {any} */ var item = new Gate();
  if (item.choose() !== 0 || item.count !== 1) throw 71;
  if (mode === 10) {
    item.alias = item.accept;
    if (item.alias(value, item) !== true || item.alias(0, item) !== false) throw 80;
    return item.trace * 10 + item.count;
  }
  if (mode === 0) {
    item.advance(true);
    item.advance(false);
    item.advance();
    return item.count;
  }
  if (mode === 1) {
    item.advance = function(skip) {
      if (this !== item) throw 72;
      this.count = this.count * 10 + arguments.length * 3 + (skip === undefined ? 0 : skip === false ? 1 : 2);
    };
    item.advance();
    item.advance(undefined);
    item.advance(false);
    item.advance(true);
    return item.count;
  }
  var original = methods.accept;
  Object.defineProperty(item, "accept", { configurable: true, get: function() {
    if (this !== item) throw 73;
    this.trace = this.trace * 10 + 1;
    if (mode === 7) throw 47;
    if (mode === 9) return original;
    return function(flag) {
      if (this !== item) throw 75;
      this.trace = this.trace * 10 + 3;
      if (mode === 6) {
        if (arguments.length === 0) return "last";
        if (flag === true) return {};
        if (flag === false) return "";
        throw 76;
      }
      if (flag !== true) throw 77;
      if (mode === 8) throw 48;
      return value;
    };
  }});
  if (mode === 6) {
    var choice = item.choose();
    return item.trace * 10 + choice;
  }
  try { item.expose(); } catch (e) {
    if (!((mode === 7 && e === 47) || (mode === 8 && e === 48))) throw e;
    return item.trace * 100 + item.count;
  }
  if (mode === 7 || mode === 8 || item.saved !== value) throw 78;
  return item.trace * 100 + item.count;
}
`;

// Prove that the fixture actually takes both private ABIs and their dispatcher
// continuations. The public adapter itself would also pass the JS oracle.
function observe(captured: WasmModule) {
  const mod = structuredClone(captured);
  const types = indexPhysicalTypes(mod.types).entries;
  const input = counter(mod, "input"),
    inputMiss = counter(mod, "inputMiss");
  const hit = { omitted: counter(mod, "omitted"), result: counter(mod, "result") };
  const miss = { omitted: counter(mod, "omittedMiss"), result: counter(mod, "resultMiss") };
  for (const fn of mod.functions) {
    if (!fn.name.startsWith("__guarded_method_")) continue;
    const block = fn.body[0];
    if (block?.op !== "block") continue;
    const def = types[fn.typeIdx]!.definition;
    const sig = def.kind === "sub" ? def.type : def;
    if (sig.kind !== "func") continue;
    const direct = block.body.findIndex((op) => {
      if (op.op !== "call") return false;
      const target = mod.functions[absoluteFuncIndex(mod, op.funcIdx)]!;
      if (!target.name.includes("__bits")) return false;
      const type = types[target.typeIdx]!.definition;
      if (type.kind !== "func") return false;
      return sig.results[0]?.kind === "i32" ? type.results[0]?.kind === "i32" : type.params[1]?.kind === "i32";
    });
    if (direct < 0) continue;
    if (sig.params.length > 2 && sig.params.at(-1)?.kind === "i32") {
      block.body.splice(direct, 0, ...input);
      fn.body.splice(1, 0, ...inputMiss);
    }
    const kind = sig.results[0]?.kind === "i32" ? "result" : sig.params.length === 2 ? "omitted" : undefined;
    if (!kind) continue;
    block.body.splice(direct, 0, ...hit[kind]);
    fn.body.splice(1, 0, ...miss[kind]);
  }
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}

it("keeps Boolean method bits private and resumes with the evaluated callee and original values", async () => {
  const names = cases.map((_, i) => "row" + i);
  const values = ["null", "null", "0", '""', "{}", '"yes"', "null", "null", "null", "true", "{}"];
  const calls = names.map((_, i) => `witness(${i}, ${values[i]})`);
  const rows = names.map((name, i) => `export function ${name}() { return +${calls[i]}; }`);
  const driver =
    `import { ${names.join(", ")} } from "./scanner.mjs";\n` +
    names.map((name, i) => `export function run${i}(): number { return +${name}(); }`).join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(subject + rows.join("\n"), driver);
    expect(result.errors.map((e) => e.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const binary = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.imports(binary)).toEqual([]);
    const captured = lastEmitted(spy);
    if (!captured) throw new Error("Missing Wasm emission");
    const observed = observe(captured);
    for (const [i, name] of cases.entries()) {
      const expected = runInNewContext('"use strict";\n' + subject + "\n" + calls[i] + ";");
      for (const wasm of [binary, observed]) {
        const { exports } = new WebAssembly.Instance(wasm);
        (exports.__module_init as () => void)();
        expect((exports["run" + i] as () => number)(), name).toBe(expected);
        if (wasm === binary) continue;
        const count = (key: string) => (exports[key] as WebAssembly.Global).value as number;
        expect(count("omitted"), name).toBeGreaterThan(0);
        expect(count("result"), name).toBeGreaterThan(0);
        expect(count("input"), name).toBeGreaterThan(0);
        if (i === 1) {
          expect(count("omittedMiss"), name).toBeGreaterThan(0);
          expect(count("inputMiss"), name).toBeGreaterThan(0);
        }
        if (i === 6) expect(count("resultMiss"), name).toBeGreaterThan(0);
      }
    }
  } finally {
    spy.mockRestore();
  }
}, 120_000);

const mixedSubject = `
var Gate = function() { this.closed = false; };
var methods = Gate.prototype;
methods.maybe = function(flag) {
  if (flag) {
    if (this.closed) return false;
    return true;
  }
  return undefined;
};
methods.test = function() {
  var score = 0;
  if (this.maybe(true)) score += 1;
  if (this.maybe(false)) score += 2;
  return score;
};
methods.expose = function(flag) { return this.maybe(flag); };
export function run() {
  var item = new Gate();
  if (item.test() !== 1 || item.expose(true) !== true || item.expose(false) !== undefined) throw 1;
  item.closed = true;
  if (item.test() !== 0 || item.expose(true) !== false || item.expose(false) !== undefined) throw 2;
  var token = {};
  item.maybe = function() { return token; };
  if (item.test() !== 3 || item.expose(false) !== token) throw 3;
  item.maybe = function() { return ""; };
  if (item.test() !== 0 || item.expose(true) !== "") throw 4;
  return 42;
}
`;

function assertMixedProjection(mod: WasmModule) {
  const types = indexPhysicalTypes(mod.types).entries;
  const entry = mod.functions.findIndex((fn) => fn.name.endsWith("__truth_bits"));
  if (entry < 0) throw new Error("Missing private mixed-return truth entry");
  const sig = types[mod.functions[entry]!.typeIdx]?.definition;
  if (sig?.kind !== "func") throw new Error("Missing private signature");
  expect(sig.params[1]?.kind).toBe("i32");
  expect(sig.results.map((type) => type.kind)).toEqual(["i32"]);

  let typedCalls = 0;
  for (const fn of mod.functions) {
    if (!fn.name.startsWith("__guarded_method_")) continue;
    const block = fn.body[0];
    if (block?.op !== "block") continue;
    walkInstructionDag(block.body, (op) => {
      if (op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === entry) typedCalls++;
    });
  }
  expect(typedCalls).toBeGreaterThan(0);
}

it("keeps undefined exact in value calls while projecting a bit for mixed-return predicates", async () => {
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(
      mixedSubject,
      'import { run } from "./scanner.mjs"; export function test(): number { return +run(); }',
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(result.binary as BufferSource);
    const { exports } = new WebAssembly.Instance(mod);
    (exports.__module_init as () => void)();
    expect((exports.test as () => number)()).toBe(42);
    const captured = lastEmitted(spy);
    if (!captured) throw new Error("Missing Wasm emission");
    assertMixedProjection(captured);
  } finally {
    spy.mockRestore();
  }
}, 120_000);

it("forwards truth through guarded return wrappers and preserves arbitrary replacement values", async () => {
  const subject = `
    var Gate = function() { this.trace = 0; };
    var methods = Gate.prototype;
    methods.leaf = function(flag) { if (flag) return true; return false; };
    methods.first = function(flag) { return this.leaf(flag); };
    methods.second = function(flag) { return this.first(flag); };
    var token = {};
    function probe(row) {
      var item = new Gate();
      if (row === 2 || row === 7) item.leaf = function() { this.trace += 3; return token; };
      if (row === 3) Object.defineProperty(item, "leaf", {
        get: function() {
          this.trace += 5;
          return function() { this.trace += 7; return ""; };
        }
      });
      if (row === 4) item.first = function() { this.trace += 11; return 0; };
      if (row === 5) item.second = function() { this.trace += 13; return "truthy"; };
      if (row === 6) Object.defineProperty(item, "leaf", {get: function() { this.trace += 17; throw 27; }});
      try {
        if (row === 7) return (item.second(true) === token ? 1 : 0) + 10 * item.trace;
        return (item.second(row !== 1) ? 1 : 0) + 10 * item.trace;
      } catch (e) { return e + 10 * item.trace; }
    }
  `;
  const emit = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(
      subject + "\nexport { probe };",
      'import { probe } from "./scanner.mjs"; export function test(row: number): number { return +probe(row); }',
    );
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = lastEmitted(emit);
    if (!mod) throw new Error("Missing Wasm emission");
    const privateReturns = mod.functions.filter(({ name }) => name.endsWith("__truth_bits"));
    expect(privateReturns.length).toBeGreaterThanOrEqual(2);
    const truth = mod.functions.findIndex(({ name }) => name === "__is_truthy");
    for (const fn of privateReturns) {
      const calls: number[] = [];
      walkInstructionDag(fn.body, (op) => {
        // (#8731) A call in return position is a tail call.
        if (op.op === "call" || op.op === "return_call") calls.push(absoluteFuncIndex(mod, op.funcIdx));
      });
      expect(calls).not.toContain(truth);
      expect(
        calls.some(
          (index) =>
            mod.functions[index]?.name.startsWith("__guarded_method_") &&
            mod.functions[index]?.name.includes("__truth"),
        ),
      ).toBe(true);
    }
    const module = new WebAssembly.Module(Uint8Array.from(result.binary));
    const expected = runInNewContext(subject + "\nprobe") as (row: number) => number;
    for (let row = 0; row < 8; row++) {
      const { exports } = new WebAssembly.Instance(module);
      (exports.__module_init as () => void)();
      expect((exports.test as (row: number) => number)(row), "variant " + row).toBe(expected(row));
    }
  } finally {
    emit.mockRestore();
  }
}, 60_000);
