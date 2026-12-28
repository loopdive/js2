// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "./helpers/absolute-func-index.js";
import type { WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { compileFixture, regionPlans, scanner } from "./helpers/prepared-ascii-scanner.js";
import { counter, instrumentCursorProofs, type ForcedCursorMiss } from "./helpers/prepared-wasm-counter.js";
import { lastEmitted } from "./helpers/emitted-module.js";

const skip = `methods.skip = function() {
  done: while (this.pos < this.input.length) {
    var ch = this.input.charCodeAt(this.pos);
    switch (ch) {
      case 32: case 9: ++this.pos; break;
      case 10: this.trace++; ++this.pos; break;
      case 12: ++this.pos; if (this.options.locations) { this.trace++; } break;
      case 47: this.trace += 2; this.pos += 4; break;
      default: break done;
    }
  }
};`;
const prefix = scanner
  .replace("{override: null}", "{override: null, preserve: false}")
  .replace("methods.skip = function() {};", skip)
  .replace("this.skip();", "if (!context || !context.preserve) { this.skip(); }");

it("requires the whole preceding method to advance the same cursor under the original context test", () => {
  function plan(code: string) {
    const file = ts.createSourceFile(
      "scanner.mjs",
      code + "\nexport {};",
      ts.ScriptTarget.Latest,
      true,
      ts.ScriptKind.JS,
    );
    return regionPlans(file);
  }
  function skipPlan(code: string) {
    const regions = plan(code);
    expect(regions).toHaveLength(1);
    return regions[0]!.skip;
  }
  const guard = skipPlan(prefix);
  expect(guard).toMatchObject({ method: "skip", preserve: "preserve" });
  expect(guard!.consume[0]! & (1 << 12)).toBe(1 << 12);
  expect(guard!.consume[0]! & (1 << 10)).toBe(0);
  const unrelated = skipPlan(prefix.replace(skip, skip.replace("this.options.locations", "this.options.track")));
  expect(unrelated!.consume[0]! & (1 << 12)).toBe(0);
  expect(skipPlan(prefix.replace(skip, skip.replaceAll("this.pos", "this.otherPos")))).toBeUndefined();
  expect(skipPlan(prefix.replace("done: while", "this.trace++; done: while"))).toBeUndefined();
  expect(skipPlan(prefix.replace("!context.preserve", "!context.pos"))).toBeUndefined();
  expect(plan(prefix.replace("this.start = this.pos;", "this.charCodeAt = this.pos;"))).toHaveLength(0);
  expect(skipPlan(prefix.replace("!context ||", "context ||"))).toBeUndefined();
});

// The original method runs on a source miss. Replaced methods and a true preserve flag bypass it too.
const cases = [
  ["fused", ""],
  ["fused", 'scan.input = "a";'],
  ["fused", 'scan.input = "  (";'],
  ["fused", 'scan.input = "  \\fz";'],
  [
    "fused",
    'scan.input = "   ("; Object.defineProperty(scan, "other", { get: function() { this.trace++; throw this.start * 10 + this.pos; } });',
  ],
  ["source", 'scan.input = "  \\fz"; scan.options.locations = true;'],
  [
    "source",
    'scan.input = "  \\fz"; Object.defineProperty(scan.options, "locations", { get: function() { scan.trace = scan.trace * 10 + scan.pos; return false; } });',
  ],
  ["source", 'scan.input = "";'],
  ["source", 'scan.input = "   ";'],
  ["source", 'scan.input = "  /**/z";'],
  ["source", 'scan.input = " \\nz";'],
  ["source", 'scan.input = "  é";'],
  ["source", "scan.options.locations = true;"],
  ["source", "scan.unit = function() { this.trace++; return 63; };"],
  ["source", 'Object.defineProperty(scan, "pos", { writable: false });'],
  ["source", 'Object.defineProperty(scan, "start", { set: function(x) { this.trace += x; this.pos++; } });'],
  [
    "source",
    'Object.defineProperty(scan, "skip", { get: function() { this.trace++; this.input = " ?"; return methods.skip; } });',
  ],
  [
    "source",
    'Object.defineProperty(String.prototype, "charCodeAt", { value: function(i) { scan.trace++; return i === 0 ? 32 : 97; } });',
  ],
  [
    "source",
    `Object.defineProperty(scan.context, "preserve", { configurable: true, get: function() {
    scan.trace++; delete this.preserve; this.preserve = false; scan.next(); return false;
  }});`,
  ],
  ["bypass", "scan.context.preserve = true;"],
  ["bypass", "scan.skip = function() { this.trace++; this.pos = 1; };"],
  ["bypass", 'Object.defineProperty(methods, "skip", { value: function() { this.trace++; throw 42; } });'],
] as const;

const subject =
  prefix +
  `
function witness(row) {
  /** @type {any} */ var scan = new Scanner();
  scan.input = "   a";
  ${cases.map(([, setup], i) => `if (row === ${i}) { ${setup} }`).join("\n")}
  var result;
  try { result = scan.next(); }
  catch (e) { result = e instanceof TypeError ? "TypeError" : "caught" + e; }
  return scan.start + "|" + scan.pos + "|" + scan.result + "|" + scan.trace + "|" + result;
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
    if (!result.success) throw new Error(JSON.stringify(result.errors));
    expect(requiredPreparedEmission(result)?.target).toBe("standalone");
    expect(requiredPreparedAbortBodies(result)).toEqual([]);
    const mod = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    for (const [i] of cases.entries()) run(mod, i);
    return structuredClone(lastEmitted(spy)!);
  } finally {
    spy.mockRestore();
  }
}

function run(mod: WebAssembly.Module, i: number) {
  const { exports } = new WebAssembly.Instance(mod);
  (exports.__module_init as () => void)();
  expect((exports["run" + i] as () => number)(), cases[i]![1]).toBe(1);
  return (key: string) => (exports[key] as WebAssembly.Global).value as number;
}

function observe(mod: WasmModule, forceMiss: ForcedCursorMiss = false) {
  const exit = mod.functions.findIndex((fn) => fn.name?.endsWith("js.object.ascii-switch-exit"));
  const region = mod.functions.find((fn) => fn.name?.endsWith("js.object.try-ascii-token-region"));
  if (exit < 0 || !region) throw new Error("Missing cursor helpers");
  // Count method entries, not iterations of the switch or calls to its fast loop test.
  const callers = mod.functions.filter((fn) => {
    let calls = false;
    walkInstructionDag(fn.body, (op) => {
      if (op.op === "call" && absoluteFuncIndex(mod, op.funcIdx) === exit) calls = true;
    });
    return calls;
  });
  expect(callers).toHaveLength(1);
  callers[0]!.body.unshift(...counter(mod, "original"));
  expect(region.body.at(-1)).toMatchObject({ op: "i32.const", value: -1 });
  instrumentCursorProofs(mod, region.body, forceMiss);
  region.body.splice(-1, 0, ...counter(mod, "rejected"));
  region.body.unshift(...counter(mod, "entered"));
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}

it("carries a checked skip cursor into dispatch and resumes the source on observable effects", async () => {
  const captured = await compileScanner();
  const mod = observe(structuredClone(captured));
  for (const [i, [route, setup]] of cases.entries()) {
    const count = run(mod, i);
    expect(count("entered"), setup).toBeGreaterThan(0);
    expect(count("original"), setup).toBe(route === "source" ? 1 : 0);
    if (route === "fused") expect(count("rejected"), setup).toBe(0);
    else expect(count("rejected"), setup).toBeGreaterThan(0);
  }
  const normal = run(mod, 0);
  for (const key of ["identity", "slot"] as const) {
    const displaced = run(observe(structuredClone(captured), key), 0);
    const unaffected = key === "identity" ? "slot" : "identity";
    expect(normal(key), key).toBeGreaterThan(0);
    expect(displaced(key), key).toBe(0);
    expect(displaced(key + "Miss"), key).toBeGreaterThan(normal(key + "Miss"));
    expect(displaced(unaffected), unaffected).toBe(normal(unaffected));
    if (key === "identity")
      expect(displaced("identityFallbackAccepted") - normal("identityFallbackAccepted")).toBe(normal("identity"));
    expect(displaced("original")).toBe(0);
    expect(displaced("rejected")).toBe(0);
  }
  const both = run(observe(captured, true), 0);
  for (const key of ["identity", "slot"] as const) {
    expect(both(key)).toBe(0);
    expect(both(key + "Miss")).toBeGreaterThan(normal(key + "Miss"));
  }
  expect(both("identityFallbackAccepted") - normal("identityFallbackAccepted")).toBe(normal("identity"));
  expect(both("original")).toBe(0);
  expect(both("rejected")).toBe(0);
}, 90_000);
