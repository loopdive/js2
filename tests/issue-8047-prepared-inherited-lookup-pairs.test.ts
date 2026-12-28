// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import { lastEmitted } from "./helpers/emitted-module.js";
import { PROP_ENTRY_FIELD } from "../src/runtime/wasmgc/values/object-layouts.js";
import { someInstruction, walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import type { Instr, WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileFixture, scanner } from "./helpers/prepared-ascii-scanner.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

// Each mutation follows two successful scans of the same receiver. The word
// method leaves pos unchanged, so all three calls can take the same route.
const cases = [
  ["cold", ""],
  ["warm", ""],
  ["replaced first method", "methods.current = function() { calls++; return 63; };"],
  ["replaced middle method", "methods.unit = function(i) { calls++; return 63 + i; };"],
  ["replaced last method", "methods.dispatch = function(code) { calls++; this.result = code + 7; };"],
  [
    "deleted and reinserted same closure",
    "var unit = methods.unit; delete methods.unit; methods.unit = unit;",
    "refresh",
  ],
  [
    "missing method, then new cell",
    `var current = methods.current;
     delete methods.current;
     try { item.next(); } catch (e) { if (!(e instanceof TypeError)) throw e; calls++; }
     methods.current = current;`,
    "structural",
  ],
  [
    "own shadow then inherited again",
    `item.current = function() { calls++; return 63; };
     item.next();
     delete item.current;`,
    "structural",
  ],
  [
    "inherited getter runs once and throws",
    `Object.defineProperty(methods, "dispatch", { get: function() {
       if (this !== item) throw 81;
       calls++;
       throw 42;
     }});`,
  ],
  [
    "getter invokes setter, which restores the method and reenters",
    `var saved = methods.current;
     Object.defineProperty(methods, "current", { configurable: true,
       get: function() {
         if (this !== item) throw 82;
         calls++;
         this.current = saved;
         return function() { if (this !== item) throw 83; calls += 100; return 63; };
       },
       set: function(fn) {
         if (this !== item) throw 84;
         calls += 10;
         Object.defineProperty(methods, "current", { value: fn, writable: true, configurable: true });
         this.next();
       }
     });`,
    "reenter",
  ],
  [
    "own null value shadows the inherited method",
    `item.current = null;
     try { item.next(); } catch (e) { if (!(e instanceof TypeError)) throw e; calls++; }
     delete item.current;`,
    "structural",
  ],
] as const;

// Promote a real receiver and seed the layout keys. The observable skip precedes
// the speculative region. Falling back must never replay it or a user getter.
const subject =
  `// Include primitive and boxed receivers so ordinary method reads use the receiver normalizer.
function tag(value) { return value.tag; }
Object.defineProperty(Number.prototype, "tag", { get: function() { return 11; } });
Object.defineProperty(String.prototype, "tag", { get: function() { return 12; } });
Object.defineProperty(Boolean.prototype, "tag", { get: function() { return 13; } });
if (tag(3) !== 11 || tag("a") !== 12 || tag(new String("a")) !== 12 || tag(true) !== 13) throw 81;
` +
  scanner.replace("methods.skip = function() {};", "methods.skip = function() { this.trace = this.trace * 10 + 1; };") +
  `
${Array.from({ length: 130 }, (_, i) => `methods.slot${i} = ${i};`).join("\n")}
methods.prime = function() {
  return this.current === this.current && this.unit === this.unit &&
    this.dispatch === this.dispatch && this.input === this.input && this.pos === this.pos;
};
function witness(row) {
  /** @type {any} */ var item = new Scanner(), calls = 0, caught = 0;
  if (!item.prime()) throw 77;
  item.next();
  if (row !== 0) {
    item.next();
    ${cases.map(([, setup], i) => `if (row === ${i}) { ${setup} }`).join("\n")}
    try { item.next(); } catch (e) { if (e !== 42) throw e; caught = e; }
  }
  return item.trace + "|" + item.result + "|" + item.start + "|" + item.pos + "|" + calls + "|" + caught;
}
`;

async function compileScanner() {
  const names = cases.map((_, i) => "row" + i);
  const rows = names.map((name, i) => {
    const expected = runInNewContext('"use strict";\n' + subject + "\nwitness(" + i + ");");
    return `export function ${name}() { return +(witness(${i}) === ${JSON.stringify(expected)}); }`;
  });
  const driver =
    `import { ${names.join(", ")} } from "./scanner.mjs";\n` +
    names.map((name, i) => `export function run${i}(): number { return +${name}(); }`).join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    const result = await compileFixture(subject + rows.join("\n"), driver);
    expect(result.errors.map((error) => error.message)).toEqual([]);
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const binary = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.imports(binary)).toEqual([]);
    const mod = lastEmitted(spy);
    if (!mod) throw new Error("Missing Wasm emission");
    return { binary, mod };
  } finally {
    spy.mockRestore();
  }
}

function countDirectChecks(mod: WasmModule, instructions: Instr[]) {
  const hits = counter(mod, "direct");
  walkInstructionDag(instructions, (op) => {
    if (op.op !== "block") return;
    const tail = op.body.at(-1);
    if (tail?.op !== "br" || tail.depth !== 1) return;
    // The shared layout guard now checks all three live method descriptors
    // in the same block. Count only successful checks on this direct path.
    const checks: number[] = [];
    const slots = new Set<number>();
    for (const [i, read] of op.body.entries()) {
      const field = op.body[i - 2],
        failed = op.body[i + 5];
      if (
        read.op !== "struct.get" ||
        read.fieldIdx !== PROP_ENTRY_FIELD.value ||
        op.body[i - 1]?.op !== "local.tee" ||
        field?.op !== "struct.get" ||
        op.body[i + 3]?.op !== "ref.test" ||
        op.body[i + 4]?.op !== "i32.eqz" ||
        failed?.op !== "br_if" ||
        failed.depth !== 0
      )
        continue;
      slots.add(field.fieldIdx);
      checks.push(i + 6);
    }
    if (checks.length !== 3) return;
    expect(slots.size).toBe(3);
    expect(someInstruction(op.body, ({ op }) => /^(?:return_)?call(?:_indirect|_ref)?$/.test(op))).toBe(false);
    for (const at of checks.reverse()) op.body.splice(at, 0, ...hits);
  });
}

function countTableSearches(mod: WasmModule, instructions: Instr[]) {
  // A changed target may reenter the lookup helper and still reuse its
  // cached cell. Count the actual search on either uncached exit.
  const scans = counter(mod, "parents");
  const find = mod.functions.findIndex((fn) => fn.name === "__ordinary_object_findOwn");
  const fast = instructions[0];
  if (fast?.op !== "block") throw new Error("Missing parent cache guard");
  for (const body of [fast.body, instructions]) {
    const at = body.findIndex((op) => op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === find);
    if (at < 0) throw new Error("Missing parent table search");
    body.splice(at, 0, ...scans);
  }
}

function observe(captured: WasmModule) {
  const mod = structuredClone(captured);
  const region = mod.functions.find((fn) => fn.name?.endsWith("js.object.try-ascii-token-region__views"));
  const parent = mod.functions.find((fn) => fn.name === "__lookup_layout_parent");
  if (!region) throw new Error("Missing compiled token region");
  if (!parent) throw new Error("Missing inherited descriptor lookup");
  countDirectChecks(mod, region.body);
  countTableSearches(mod, parent.body);
  parent.body.unshift(...counter(mod, "parentEntries"));
  region.body.unshift(...counter(mod, "entered"));
  expect(region.body.at(-1)).toMatchObject({ op: "i32.const", value: -1 });
  region.body.splice(-1, 0, ...counter(mod, "rejected"));
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}

function run(binary: WebAssembly.Module, i: number) {
  const { exports } = new WebAssembly.Instance(binary);
  (exports.__module_init as () => void)();
  expect((exports["run" + i] as () => number)(), cases[i]![0]).toBe(1);
  return (key: string) => (exports[key] as WebAssembly.Global).value as number;
}

it("reuses live methods after warmup and resumes once after a changed descriptor or method", async () => {
  const { binary, mod } = await compileScanner();
  for (const [i] of cases.entries()) run(binary, i);
  const observed = observe(mod);
  const cold = run(observed, 0);
  const warm = run(observed, 1);
  // The cold path must validate all three inherited methods. Two further
  // scans of that same receiver must perform no additional parent lookup.
  expect(cold("entered")).toBe(1);
  expect(cold("parentEntries")).toBe(3);
  expect(cold("parents")).toBe(3);
  expect(cold("direct")).toBe(0);
  expect(cold("rejected")).toBe(0);
  expect(warm("entered")).toBe(3);
  expect(warm("parentEntries")).toBe(cold("parentEntries"));
  expect(warm("parents")).toBe(cold("parents"));
  expect(warm("direct")).toBe(6);
  expect(warm("rejected")).toBe(0);
  // Real mutations force misses without changing any compiler-proven arguments.
  // Restoring the original closure in a new cell needs a fresh proof but no JS fallback.
  for (const [i, [name, , mode]] of cases.entries()) {
    if (i < 2) continue;
    const count = run(observed, i);
    expect(count("entered"), name).toBe(mode === "structural" || mode === "reenter" ? 4 : 3);
    // Only structural edits need a new lookup. For in-place replacements the
    // current value or getter must reject even when both cells remain cached.
    if (mode === "structural" || mode === "refresh") expect(count("parents"), name).toBeGreaterThan(warm("parents"));
    else expect(count("parents"), name).toBe(warm("parents"));
    expect(count("rejected"), name).toBe(mode === "refresh" ? 0 : 1);
  }
}, 120_000);
