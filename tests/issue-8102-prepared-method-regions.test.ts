// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import { absoluteFuncIndex } from "../src/emit/resolve-layout.js";
import type { WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { walkInstructionDag } from "../src/wasm/model/instruction-walk.js";
import { compileFixture, scanner } from "./helpers/prepared-ascii-scanner.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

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

// The original method runs on a source miss. Replaced methods and a true preserve flag bypass it too.
const cases = [
  ["ok", ""],
  ["ok", "delete methods.current; methods.current = old;"],
  ["ok", "scan.current = function(){this.trace++;return 98;};"],
  ["ok", "delete methods.current;"],
  ["ok", "Object.defineProperty(methods,'current',{get:function(){this.trace++;this.input='  a';return old;}});"],
  ["ok", "Object.defineProperty(scan,'current',{get:function(){this.trace++;throw 7;}});"],
  ["ok", "Object.defineProperty(methods,'dispatch',{get:function(){this.trace++;throw 8;}});"],
  ["ok", "methods.current=function(){this.trace++;return 99;};"],
  ["ok", "scan.input='  ('; Object.defineProperty(methods,'other',{get:function(){this.trace++;throw this.pos;}});"],
  ["ok", "Object.defineProperty(methods,'current',{get:function(){this.trace+=11;return old;}});"],
  ["ok", "Object.defineProperty(scan,'current',{get:function(){this.trace+=17;return old;}});"],
  ["ok", "Object.defineProperty(methods,'current',{value:undefined});"],
  [
    "ok",
    "delete methods.current; Object.defineProperty(methods,'current',{get:function(){this.trace+=23;return old;}});",
  ],
  ["ok", "scan.current=old; delete scan.current; scan.current=function(){this.trace+=19;return 98;};"],
] as const;
const subject =
  prefix +
  `
methods.advance = function(a,b) {
  var old = this.pos;
  this.pos = a;
  this.start = b;
  return old;
};
methods.checkMethods = function() {
 return this.current && this.unit && this.dispatch && this.skip && this.other && this.input && this.options && this.context && this.next && this.finish;
};
// Keep primitive wrappers reachable to exercise the fused property reader.
function read(value) { return value.tag; }
read(new Number(1)); read(new Boolean(false)); read(new String("s"));
${Array.from({ length: 130 }, (_, i) => `methods.slot${i} = ${i};`).join("\n")}
function witness(row) {
  var old=methods.current;
  /** @type {any} */ var scan = new Scanner();
  if (!scan.checkMethods()) throw 77;
  scan.input = "   a";
  scan.next(); scan.pos=0; scan.start=-1; scan.trace=0; scan.result=0;
  scan.next(); scan.pos=0; scan.start=-1; scan.trace=0; scan.result=0;
  ${cases.map(([, setup], i) => `if (row === ${i}) { ${setup} }`).join("\n")}
  var result;
  try { result = scan.next(); }
  catch (e) { result = e instanceof TypeError ? "TypeError" : "caught" + e; }
  var item = new Scanner();
  var first = item.advance(3,5), second = item.advance(7,11);
  var state = first + ":" + second + ":" + item.pos + ":" + item.start;
  Object.defineProperty(item, "start", {set:function(v){this.trace += v + this.pos;}});
  var third = item.advance(13,17);
  return state + ":" + third + ":" + item.trace + "|" + scan.start + "|" + scan.pos + "|" + scan.result + "|" + scan.trace + "|" + result;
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
    return structuredClone(spy.mock.calls.at(-1)![0]);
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

function observe(mod: WasmModule, forceMiss = false) {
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

  expect(region.body.at(-1)).toMatchObject({ op: "i32.const", value: -1 });
  const writes = mod.functions.filter((fn) => {
    const slow = fn.body.at(-1);
    return (
      fn.name?.startsWith("__write_bound_group_") &&
      slow?.op === "call" &&
      mod.functions[absoluteFuncIndex(mod, slow.funcIdx)]?.name?.endsWith("js.object.try-replace-data-pair")
    );
  });
  expect(writes).toHaveLength(1);
  const write = writes[0]!;
  const entry = counter(mod, "writes"),
    fastWrite = counter(mod, "fastWrites");
  write.body.unshift(...entry);
  walkInstructionDag(write.body, (op) => {
    if (op.op === "block" && op.body.at(-1)?.op === "return") op.body.splice(-1, 0, ...fastWrite);
  });
  const hit = counter(mod, "warmPair");
  const fallback = counter(mod, "slowPair");
  walkInstructionDag(region.body, (op) => {
    if (op.op !== "block" || op.blockType.kind !== "empty") return;
    const fast = op.body[0];
    if (
      fast?.op !== "block" ||
      fast.body.at(-1)?.op !== "br" ||
      (op.body[1]?.op !== "local.get" && op.body[1]?.op !== "global.get") ||
      !op.body.some(
        (o) =>
          o.op === "call" &&
          mod.functions[absoluteFuncIndex(mod, o.funcIdx)]?.name?.startsWith("__resume_method_region_"),
      ) ||
      !fast.body.some((o) => o.op === "if" && o.then.some((t) => t.op === "array.set")) ||
      fast.body.filter((o) => o.op === "ref.test").length < 3
    )
      return;
    if (forceMiss) fast.body.splice(-1, 0, { op: "br", depth: 0 });
    fast.body.splice(-1, 0, ...hit);
    op.body.splice(1, 0, ...fallback);
  });
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}
it("recovers after deletion, shadowing, reinsertion and accessor conversion", async () => {
  const captured = await compileScanner();
  for (const force of [false, true]) {
    const mod = observe(structuredClone(captured), force);
    for (const [i] of cases.entries()) {
      const count = run(mod, i);
      expect(count("writes")).toBe(3);
      expect(count("fastWrites")).toBe(1);
      expect(count("slowPair")).toBeGreaterThan(0);
      if (force) expect(count("warmPair")).toBe(0);
      else {
        expect(count("warmPair")).toBeGreaterThan(0);
        if (i === 0) expect(count("warmPair")).toBe(2);
        if ([1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13].includes(i)) expect(count("slowPair")).toBeGreaterThan(1);
      }
    }
  }
}, 90000);
