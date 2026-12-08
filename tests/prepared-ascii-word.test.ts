// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { planAsciiPrefix, planAsciiWordEnd } from "../src/ir/analysis/ascii-prefix-loop.js";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";

const source = String.raw`
function wordCode(unit, version) {
  if (unit < 128) return unit >= 97 && unit <= 122;
  return version && unit === 233;
}
var Scanner = function() { this.input = "abc;"; this.pos = 0; this.opts = {v: 6}; this.trace = 0; this.seed = ""; };
var methods = Scanner.prototype;
methods.unit = function(i) { return this.input.charCodeAt(i); };
methods.current = function() { return this.unit(this.pos); };
methods.word = function() {
  var word = this.seed, first = true, chunkStart = this.pos;
  var version = this.opts.v >= 6;
  while (this.pos < this.input.length) {
    var unit = this.current();
    if (wordCode(unit, version)) {
      this.pos += unit <= 65535 ? 1 : 2;
    } else if (unit === 92) {
      word += this.input.slice(chunkStart, this.pos);
      this.pos += 2;
      word += first ? "F" : "L";
      chunkStart = this.pos;
    } else {
      break;
    }
    first = false;
  }
  return word + this.input.slice(chunkStart, this.pos);
};
function witness(row) {
  /** @type {any} */ var scan = new Scanner();
  if (row === 1) scan.input = "abc";
  if (row === 2) scan.input = "abé;";
  if (row === 3) scan.input = "\\ua;";
  if (row === 4) scan.input = "ab\\uz;";
  if (row === 5) scan.input = "";
  if (row === 6) scan.input = "?";
  if (row === 7) Object.defineProperty(String.prototype, "slice", {
    value: function(a, b) { scan.trace += 1; return "different"; }, configurable: true, writable: true,
  });
  if (row === 8) Object.defineProperty(scan, "current", {
    get: function() { this.trace += 2; return function() { return 63; }; },
  });
  if (row === 9) {
    var old = scan.opts;
    Object.defineProperty(scan, "opts", { get: function() { this.pos = 2; return old; } });
  }
  if (row === 10) Object.defineProperty(scan, "pos", { writable: false });
  if (row === 11) scan.input = "abc" + "def;";
  if (row === 12) scan.pos = -1;
  if (row === 13) scan.input = "abc😀;";
  if (row === 14) scan.seed = "P";
  if (row === 15) Object.defineProperty(String.prototype, "slice", {
    get: function() {
      scan.trace += scan.pos;
      return function(a, b) { return "accessor"; };
    },
  });
  var result = "";
  try { result = scan.word(); }
  catch (error) { return error instanceof TypeError ? -7 : -8; }
  var x = 0;
  for (var k = 0; k < result.length; k++) { x = x * 31 + result.charCodeAt(k); }
  return x + scan.pos * 17 + scan.trace * 100000;
}
`;

function plans(sourceText: string): number {
  const file = ts.createSourceFile(
    "word.mjs",
    sourceText + "\nexport {};",
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let count = 0;
  function visit(node: ts.Node) {
    if (ts.isWhileStatement(node)) {
      const prefix = planAsciiPrefix(node);
      if (prefix && planAsciiWordEnd(node, prefix)) count++;
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
  return count;
}

it("proves only a terminal ASCII exit with the original slice range", () => {
  expect(plans(source)).toBe(1);
  expect(plans(source.replace("} else if (unit === 92)", "} else if (unit > 92)"))).toBe(0);
  expect(
    plans(
      source
        .replace("slice(chunkStart, this.pos);", "slice(chunkStart, this.pos + 1);")
        .replace(
          "return word + this.input.slice(chunkStart, this.pos);",
          "return word + this.input.slice(chunkStart, this.pos + 1);",
        ),
    ),
  ).toBe(0);
  expect(
    plans(source.replace("return word + this.input.slice", "this.trace++;\n  return word + this.input.slice")),
  ).toBe(0);
  expect(plans(source.replace("return word + this.input.slice", "return externalWord + this.input.slice"))).toBe(0);
});

it("preserves the slice, cursor, original replacements, escapes, Unicode and errors", async () => {
  const rows = Array.from({ length: 16 }, (_, i) => "row" + i);
  const subject =
    source + rows.map((name, i) => "export function " + name + "() { return +witness(" + i + "); }").join("\n");
  const driver =
    "import { " +
    rows.join(", ") +
    ' } from "./word.mjs";\n' +
    rows.map((name, i) => "export function count" + i + "(): number { return +" + name + "(); }").join("\n");
  const result = await compileMulti({ "word.mjs": subject, "driver.ts": driver }, "driver.ts", {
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
  expect(Buffer.from(result.binary).includes("js.object.scan-ascii-word")).toBe(true);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  for (const [i] of rows.entries()) {
    const expected = runInNewContext('"use strict";\n' + source + "\nwitness(" + i + ");");
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    expect((exports["count" + i] as () => number)(), "variant " + i).toBe(expected);
  }
}, 60_000);
