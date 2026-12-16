// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import type { WasmModule } from "../src/ir/types.js";
import { requiredPreparedAbortBodies, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";
import { compileFixture } from "./helpers/prepared-ascii-scanner.js";
import { counter } from "./helpers/prepared-wasm-counter.js";

// Only this version reads a property on several primitive receiver types.
const receivers = `
function read(v) { return v.marker; }
Number.prototype.marker = 1; String.prototype.marker = 2;
Boolean.prototype.marker = 3; Symbol.prototype.marker = 4;
if (read(1) !== 1 || read("x") !== 2 || read(true) !== 3 || read(Symbol()) !== 4) throw 70;
`;

const subject = `
var p = {}, trace = 0, changing = {}, bad = {}, source = {};
changing.valueOf = function() {
  trace = trace * 10 + 1;
  changing.valueOf = function() { trace = trace * 10 + 2; return 9; };
  return 1;
};
bad.valueOf = function() { if (++trace === 2) throw 71; return -1; };
Object.defineProperty(source, "x", {get: function() { return ++trace; }});
p.test = function(x) {
  return (x < 2 ? 1 : 0) + (x <= 3 ? 2 : 0) + (x > 2 ? 4 : 0) + (x >= 2 ? 8 : 0)
    + (x === 3 ? 16 : 0) + (x !== 3 ? 32 : 0);
};
p.sign = function(x) { return x < 2 && 1 / x < 0 ? 1 : 0; };
p.loop = function(x, y) {
  var r = 0;
  for (var i = 0; i < 4; i++) {
    r = r * 2 + (x < 2 ? 1 : 0);
    if (i === 1) x = y;
  }
  return r;
};
p.caught = function(x, y) {
  var a = x < 2;
  try { x = y; throw 5; } catch (e) { trace += e; }
  return (a ? 1 : 0) + (x < 2 ? 2 : 0);
};
p.reenter = function(x, n) {
  var a = x < 3;
  if (n) trace += p.reenter(4, 0);
  return (a ? 1 : 0) + (x <= 3 ? 2 : 0);
};
`;

const cases = [
  "p.test(1)",
  "p.test(3.25)",
  "p.test(changing)",
  "p.test(bad)",
  "p.test(Symbol())",
  "p.sign(0)",
  "p.sign(-0)",
  "p.test(NaN)",
  "p.test(Infinity)",
  "p.test(-1073741825)",
  "p.test('2')",
  "p.test(null)",
  "p.test(source.x)",
  "p.test(source.x) + p.test(source.x)",
  "p.loop(1, 3)",
  "p.loop(1, changing)",
  "p.caught(1, 3)",
  "p.reenter(2, 1)",
  "p.reenter(changing, 1)",
];

function instrument(captured: WasmModule) {
  const mod = structuredClone(captured);
  const projection = mod.functions.find((fn) => fn.name === "__project_number");
  if (!projection) throw new Error("Missing Number projection");
  const arms = projection.body.filter((op) => op.op === "if");
  expect(arms).toHaveLength(2);
  arms[0]!.then.unshift(...counter(mod, "small"));
  arms[1]!.then.unshift(...counter(mod, "double"));
  projection.body.splice(-2, 0, ...counter(mod, "miss"));
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}

it("preserves numeric results, coercion order and throws with and without property-read normalization", async () => {
  const names = cases.map((_, i) => "row" + i);
  const driver =
    `import { ${names.join(", ")} } from "./scanner.mjs";\n` +
    names.map((name, i) => `export function run${i}(): number { return +${name}(); }`).join("\n");
  const bodies = cases.map(
    (expression) => `
      var result;
      try { result = ${expression}; }
      catch (e) {
        if (e === 71) result = 71;
        else if (e instanceof TypeError) result = 72;
        else throw e;
      }
      return result + trace * 100;`,
  );
  const rows = bodies.map((body, i) => `export function ${names[i]}() { ${body} }`).join("\n");
  const spy = vi.spyOn(emitter, "emitBinary");
  try {
    for (const withReads of [false, true]) {
      const source = (withReads ? receivers : "") + subject;
      spy.mockClear();
      const result = await compileFixture(source + rows, driver);
      expect(result.errors.map((e) => e.message)).toEqual([]);
      expect(requiredPreparedEmission(result)?.target).toBe("standalone");
      expect(requiredPreparedAbortBodies(result)).toEqual([]);
      const binary = new WebAssembly.Module(Uint8Array.from(result.binary));
      expect(WebAssembly.Module.imports(binary)).toEqual([]);
      const captured = spy.mock.calls.at(-1)?.[0];
      if (!captured) throw new Error("Missing Prepared emission");
      expect(captured.functions.some((fn) => fn.name === "__property_read_base")).toBe(withReads);
      const counted = instrument(captured);
      for (const [i, expression] of cases.entries()) {
        const expected: unknown = runInNewContext('"use strict";\n' + source + "\n(function() {" + bodies[i] + "})();");
        for (const wasm of [binary, counted]) {
          const { exports } = new WebAssembly.Instance(wasm);
          (exports.__module_init as () => void)();
          // The first three rows exercise the three exits after initialization.
          const label = ["small", "double", "miss"][i];
          const count = wasm === counted && label ? (exports[label] as WebAssembly.Global) : undefined;
          const before = count ? Number(count.value) : 0;
          expect((exports["run" + i] as () => number)(), expression).toBe(expected);
          if (count) expect(Number(count.value), expression).toBeGreaterThan(before);
        }
      }
    }
  } finally {
    spy.mockRestore();
  }
}, 180_000);
