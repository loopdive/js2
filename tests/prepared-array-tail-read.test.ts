// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";

const subject = `
var Parser = function() { this.group = [4, 9]; this.trace = 0; };
Parser.prototype.peek = function() { return this.group[this.group.length - 1]; };
function witness(row) {
  /** @type {any} */ var parser = new Parser();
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
  try {
    var value = parser.peek();
    return parser.trace * 100 + (value === null ? 61 : value === undefined ? 63 : value);
  } catch (error) {
    return error instanceof TypeError ? -7 : -8;
  }
}
`;

it("keeps live array tail reads and replays observable or missing properties", async () => {
  const count = 11;
  const exports = Array.from({ length: count }, (_, i) => "row" + i);
  const source =
    subject + exports.map((name, i) => "export function " + name + "() { return +witness(" + i + "); }").join("\n");
  const driver =
    "import { " +
    exports.join(", ") +
    ' } from "./subject.mjs";\n' +
    exports.map((name, i) => "export function test" + i + "(): number { return +" + name + "(); }").join("\n");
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
  for (let i = 0; i < count; i++) {
    const expected = runInNewContext('"use strict";\n' + subject + "\nwitness(" + i + ");");
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    expect((exports["test" + i] as () => number)(), "variant " + i).toBe(expected);
  }
}, 60_000);
