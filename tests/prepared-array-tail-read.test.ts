// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as emitter from "../src/emit/binary.js";
import type { WasmModule } from "../src/ir/types.js";
import { counter, instrumentCursorProofs } from "./helpers/prepared-wasm-counter.js";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { lastEmitted } from "./helpers/emitted-module.js";

// A large prototype enables the receiver layout. Bind the field before changing its value or descriptor.
const layout = `
  ${Array.from({ length: 132 }, (_, i) => "Parser.prototype.k" + i + " = " + i + ";").join("\n")}
  Parser.prototype.prime = function () {
    return this.k0 + this.k1 + this.k2 + this.k3 + this.k4 + this.k5 + this.k6 + this.k7 + this.group.length;
  };
`;
const program = (bound: boolean) => `
var Parser = function() { this.group = [4, 9]; this.trace = 0; };
Parser.prototype.peek = function() { return this.group[this.group.length - 1]; };
${bound ? layout : ""}
function witness(row) {
  /** @type {any} */ var parser = new Parser();
  ${bound ? "if (row !== 14) parser.prime();" : ""}
  if (row === 1) { parser.group = [0]; parser.group[0] = null; }
  if (row === 2) {
    parser.group = [];
    parser.group["-1"] = 17;
  }
  if (row === 3) {
    var ordinary = { length: 1 };
    Object.defineProperty(ordinary, "0", { value: 19 });
    parser.group = ordinary;
  }
  if (row === 4) {
    parser.group = [];
    parser.group.length = 1;
    Object.defineProperty(Array.prototype, "0", { value: 23, writable: true, configurable: true });
  }
  if (row === 5) Object.defineProperty(parser.group, "1", { get: function() { parser.trace += 1; return 31; } });
  if (row === 6) {
    var first = [37, 41];
    var second = [43];
    Object.defineProperty(parser, "group", { get: function() { return ++parser.trace === 1 ? first : second; } });
  }
  if (row === 7) parser.group = null;
  if (row === 8) { parser.group = [0]; parser.group[0] = undefined; }
  if (row === 9) {
    Parser.prototype.group = [71];
    delete parser.group;
  }
  if (row === 10) { parser.group = []; parser.group[1073741824] = 83; }
  if (row === 11) parser.group = [53, 59];
  if (row === 12) {
    var replace = function (alias) { delete alias.group; alias.group = [67]; };
    replace(parser);
  }
  if (row === 13) {
    delete parser.group;
    Object.defineProperty(Parser.prototype, "group", { get: function() { return ++parser.trace === 1 ? [71, 73] : [79]; } });
  }
  if (row === 15 || row === 16) {
    Parser.prototype.group = [83, 89];
    delete parser.group;
    ${bound ? "parser.prime();" : ""}
    if (row === 16) Object.defineProperty(Parser.prototype, "group", {
      get: function() { return ++parser.trace === 1 ? [97, 101] : [103]; }
    });
  }
  try {
    var value = parser.peek();
    return parser.trace * 100 + (value === null ? 61 : value === undefined ? 63 : value);
  } catch (error) {
    return error instanceof TypeError ? -7 : -8;
  }
}
`;

// A displaced slot must recover through the original lookup, not replay the entire expression.
function observe(mod: WasmModule, displace: boolean) {
  const tail = mod.functions.find((fn) => fn.name?.endsWith("js.object.try-array-tail-read"));
  if (!tail) throw new Error("Missing tail helper");
  instrumentCursorProofs(mod, tail.body, displace);
  tail.body.unshift(...counter(mod, "tailProbe"));
  expect(tail.body.at(-1)?.op).toMatch(/^ref\.null/);
  tail.body.splice(-1, 0, ...counter(mod, "rejected"));
  return new WebAssembly.Module(Uint8Array.from(emitter.emitBinary(mod)));
}

it.each([false, true])(
  "reads the live array tail and preserves observable lookups (bound %s)",
  async (bound) => {
    const subject = program(bound);
    const count = 17;
    const exports = Array.from({ length: count }, (_, i) => "row" + i);
    const source =
      subject + exports.map((name, i) => "export function " + name + "() { return +witness(" + i + "); }").join("\n");
    const driver =
      "import { " +
      exports.join(", ") +
      ' } from "./subject.mjs";\n' +
      exports.map((name, i) => "export function test" + i + "(): number { return +" + name + "(); }").join("\n");
    const spy = vi.spyOn(emitter, "emitBinary");
    try {
      const result = await compileMulti({ "subject.mjs": source, "driver.ts": driver }, "driver.ts", {
        backend: "wasmgc",
        target: "standalone",
        deferTopLevelInit: true,
        optimize: false,
        allowJs: true,
        sourceMap: false,
        skipSemanticDiagnostics: true,
        wholeProgram: { kind: "prepared-program-required", version: 1 },
      });
      if (!result.success) throw new Error(JSON.stringify(result.errors));
      expect(requiredPreparedEmission(result)?.target).toBe("standalone");
      expect(requiredPreparedAbortBodies(result)).toEqual([]);
      expect(Buffer.from(result.binary).includes("js.object.try-array-tail-read")).toBe(true);
      const module = new WebAssembly.Module(result.binary as BufferSource);
      expect(WebAssembly.Module.imports(module)).toEqual([]);
      const captured = lastEmitted(spy)!;
      const normal = observe(structuredClone(captured), false);
      const displaced = observe(structuredClone(captured), true);
      function run(binary: WebAssembly.Module, i: number, expected: number) {
        const { exports } = new WebAssembly.Instance(binary);
        (exports.__module_init as () => void)();
        expect((exports["test" + i] as () => number)(), "variant " + i).toBe(expected);
        return (key: string) => (exports[key] as WebAssembly.Global).value as number;
      }
      for (let i = 0; i < count; i++) {
        const expected = runInNewContext('"use strict";\n' + subject + "\nwitness(" + i + ");");
        run(module, i, expected);
        const forced = run(displaced, i, expected);
        if (i === 0 || i === 14) {
          const cached = bound && i !== 14;
          const live = run(normal, i, expected);
          expect(live("tailProbe")).toBe(cached ? 0 : 1);
          // (#8536) One lookup, of the field: the end of a dense array needs none.
          expect(live("slot") + live("slotMiss")).toBe(cached ? 0 : 1);
          expect(live("rejected")).toBe(0);
          expect(forced("slot")).toBe(0);
          expect(forced("slotMiss")).toBe(cached ? 0 : 1);
          expect(forced("rejected")).toBe(0);
        }
        // Accessors and an unrepresentable length still require the exact source reads.
        if (i === 5 || i === 6 || i === 10 || i === 13 || i === 16) expect(forced("rejected"), "variant " + i).toBe(1);
      }
    } finally {
      spy.mockRestore();
    }
  },
  60_000,
);
