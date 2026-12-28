// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { planRegExpLineTerminatorRange } from "../src/ir/analysis/regexp-line-terminator-range.js";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";

const source = String.raw`
var lineBreak = /\r\n?|\n|\u2028|\u2029/;
var Reader = function() { this.input = "a\nb"; this.from = 0; this.to = 3; this.trace = 0; };
Reader.prototype.contains = function() { return lineBreak.test(this.input.slice(this.from, this.to)); };
function witness(row) {
  /** @type {any} */ var reader = new Reader();
  if (row === 1) reader.to = 1;
  if (row === 2) reader.from = reader.to;
  if (row === 3) { reader.from = 2; reader.to = 1; }
  if (row === 4) reader.input = "a\u2028b";
  if (row === 5) reader.input = "a\u2029b";
  if (row === 6) reader.input = "a\rb";
  if (row === 7) { reader.input = "a\r\nb"; reader.to = 4; }
  if (row === 8) { reader.input = "😀\nb"; reader.from = 1; reader.to = 3; }
  if (row === 9) reader.from = -2;
  if (row === 10) reader.to = 100;
  if (row === 11) reader.from = 2.5;
  if (row === 12) Object.defineProperty(reader, "from", {
    get: function() { this.trace = this.trace * 10 + 3; return 2; },
  });
  if (row === 13) {
    Object.defineProperty(reader, "to", {
      get: function() { this.trace = this.trace * 10 + 2; return 1; },
    });
    Object.defineProperty(String.prototype, "slice", {
      get: function() {
        reader.trace = reader.trace * 10 + 1;
        return function() { reader.trace = reader.trace * 10 + 3; return "\n"; };
      },
    });
  }
  if (row === 14) Object.defineProperty(lineBreak, "exec", {
    get: function() {
      reader.trace = reader.trace * 10 + 1;
      return function(text) { reader.trace = reader.trace * 10 + text.length; return null; };
    },
  });
  if (row === 15) {
    var position = {};
    Object.defineProperty(position, "valueOf", {
      value: function() { reader.trace = reader.trace * 10 + 1; return 0; },
    });
    lineBreak.lastIndex = position;
  }
  if (row === 16) lineBreak = /b/;
  if (row === 17) lineBreak = /\r\n?|\n|\u2028|\u2029/g;
  if (row === 18) Object.defineProperty(lineBreak, "test", {
    get: function() {
      reader.trace = reader.trace * 10 + 1;
      reader.to = 1;
      return function(text) { reader.trace = reader.trace * 10 + text.length; return text === "a"; };
    },
  });
  if (row === 19) Object.defineProperty(lineBreak, "lastIndex", { value: 8, writable: false });
  if (row === 20) Object.defineProperty(reader, "input", {
    get: function() {
      this.trace = this.trace * 10 + 1;
      return { slice: function() { return "abc"; } };
    },
  });
  if (row === 21) { reader.input = "\nx\n".slice(1); reader.to = 1; }
  if (row === 22) { reader.input = "\nx\n".slice(1); reader.from = 1; reader.to = 2; }
  if (row === 23) {
    var original = RegExp.prototype.test;
    Object.defineProperty(RegExp.prototype, "test", {
      configurable: true,
      get: function() {
        reader.trace = reader.trace * 10 + 3;
        reader.to = 1;
        Object.defineProperty(RegExp.prototype, "test", { value: original, writable: true });
        return original;
      },
    });
  }
  if (row === 24) Object.defineProperty(reader, "input", {
    get: function() {
      this.trace = this.trace * 10 + 2;
      lineBreak.test = function() { reader.trace += 100; return false; };
      return "a\nb";
    },
  });
  if (row === 25) {
    Object.defineProperty(lineBreak, "test", { get: function() { throw 7; } });
    Object.defineProperty(reader, "from", { get: function() { reader.trace++; return 0; } });
    try { reader.contains(); } catch (error) { return error + reader.trace * 10; }
  }
  var answer = reader.contains();
  var state = row === 17 || row === 19 ? +lineBreak.lastIndex : 0;
  return (answer ? 1 : 0) + reader.trace * 100 + state * 10;
}
`;

function plans(subject: string): number {
  const file = ts.createSourceFile("range.mjs", subject, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  let count = 0;
  function visit(node: ts.Node) {
    if (ts.isCallExpression(node) && planRegExpLineTerminatorRange(node)) count++;
    ts.forEachChild(node, visit);
  }
  visit(file);
  return count;
}

it("only selects a source range feeding a line-terminator literal test", () => {
  expect(plans(source)).toBe(1);
  expect(plans(source.replace("this.to));", "this.to + 1));"))).toBe(0);
  expect(plans(source.replace("this.input.slice(", "this.input.substring("))).toBe(0);
  expect(plans(source.replace("/\\r\\n?|\\n|\\u2028|\\u2029/;", "/\\r\\n?|\\n|\\u2028|\\u2029/g;"))).toBe(0);
});

it("preserves UTF-16 ranges, captured test methods, exec and slice effects and lastIndex", async () => {
  const rows = Array.from({ length: 26 }, (_, i) => "row" + i);
  const subject =
    source + rows.map((name, i) => "export function " + name + "() { return +witness(" + i + "); }").join("\n");
  const driver =
    "import { " +
    rows.join(", ") +
    ' } from "./range.mjs";\n' +
    rows.map((name, i) => "export function count" + i + "(): number { return +" + name + "(); }").join("\n");
  const result = await compileMulti({ "range.mjs": subject, "driver.ts": driver }, "driver.ts", {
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
  expect(Buffer.from(result.binary).includes("js.object.try-regexp-line-terminator-range")).toBe(true);
  expect(Buffer.from(result.binary).includes("js.object.own-regexp-method")).toBe(true);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  for (const [i] of rows.entries()) {
    const expected = runInNewContext('"use strict";\n' + source + "\nwitness(" + i + ");");
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    expect((exports["count" + i] as () => number)(), "variant " + i).toBe(expected);
  }
}, 60_000);
