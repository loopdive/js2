// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { planAsciiSwitch } from "../src/ir/analysis/ascii-prefix-loop.js";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";

const input = String.raw`
function isLine(unit) { return unit === 10 || unit === 13 || unit === 8232 || unit === 8233; }
var Scanner = function() {
  this.at = 0;
  this.stream = " \u00a0\r\n //skipped\u2028 /*two\u2029*/x";
  this.opts = { track: false, hook: null, events: 0 };
  this.count = 0;
};
var methods = Scanner.prototype;
methods.line = function(omit) {
  var start = this.at;
  var old = this.opts.hook && this.count;
  var unit = this.stream.charCodeAt(this.at += omit);
  while (this.at < this.stream.length && !isLine(unit)) {
    unit = this.stream.charCodeAt(++this.at);
  }
  if (this.opts.hook) { this.opts.hook(1, start, old); }
};
methods.block = function() {
  var old = this.opts.hook && this.count;
  var start = this.at, end = this.stream.indexOf("*/", this.at += 2);
  if (end === -1) { throw 7; }
  this.at = end + 2;
  if (this.opts.track) { this.count += 10; }
  if (this.opts.hook) { this.opts.hook(2, start, old); }
};
methods.skip = function() {
  scan: while (this.at < this.stream.length) {
    var unit = this.stream.charCodeAt(this.at);
    switch (unit) {
      case 32: case 160:
        ++this.at;
        break;
      case 13:
        if (this.stream.charCodeAt(this.at + 1) === 10) { ++this.at; }
      case 10: case 8232: case 8233:
        ++this.at;
        if (this.opts.track) { ++this.count; }
        break;
      case 47:
        switch (this.stream.charCodeAt(this.at + 1)) {
          case 42: this.block(); break;
          case 47: this.line(2); break;
          default: break scan;
        }
        break;
      default: break scan;
    }
  }
};
function witness(row) {
  /** @type {any} */ var scan = new Scanner();
  if (row === 1) scan.stream = " //ends here";
  if (row === 2) scan.stream = " /**/ /*again*/";
  if (row === 3) scan.stream = " ///\r\n\n  /*never";
  if (row === 4) scan.opts.track = true;
  if (row === 5) Object.defineProperty(scan.opts, "hook", {value:function (kind) { this.events += kind; }});
  if (row === 6) Object.defineProperty(scan, "line", {
    value:function () { this.count += 40; this.at = this.stream.length; },
  });
  if (row === 7) Object.defineProperty(scan, "block", {
    get:function () { this.count += 50; return function () { this.at = this.stream.length; }; },
  });
  if (row === 8) Object.defineProperty(String.prototype, "indexOf", {
    value:function () { scan.count += 60; return this.length - 3; }, configurable: true, writable: true,
  });
  if (row === 9) Object.defineProperty(String.prototype, "charCodeAt", {
    value:function () { scan.count += 70; return 120; }, configurable: true, writable: true,
  });
  if (row === 10) {
    var options = scan.opts;
    Object.defineProperty(scan, "opts", {get:function () { this.count += 80; return options; }});
  }
  if (row === 11) Object.defineProperty(scan, "at", {writable: false});
  if (row === 12) scan.stream = " \r\n/=";
  var status = 0;
  try { scan.skip(); } catch (error) { status = error === 7 ? 1 : error instanceof TypeError ? 2 : 3; }
  return +scan.at + scan.count * 100 + scan.opts.events * 10000 + status * 100000;
}
`;

function plans(source: string): number {
  const file = ts.createSourceFile(
    "subject.mjs",
    source + "\nexport {};",
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let count = 0;
  function visit(node: ts.Node) {
    if (ts.isWhileStatement(node) && planAsciiSwitch(node)?.trivia) count++;
    ts.forEachChild(node, visit);
  }
  visit(file);
  return count;
}

it("plans a closed whitespace and comment region and rejects altered cursor or line effects", () => {
  expect(plans(input)).toBe(1);
  expect(plans(input.replace("this.stream.charCodeAt(++this.at)", "this.stream.charCodeAt(--this.at)"))).toBe(0);
  expect(plans(input.replace('this.stream.indexOf("*/"', 'this.stream.indexOf("*/x"'))).toBe(0);
  expect(plans(input.replace("unit === 8233", "unit === 8234"))).toBe(0);
  expect(plans(input.replace("this.opts.hook(1, start, old);", "var isLine = null;"))).toBe(0);
  expect(plans(input + "\nisLine = function() { return false; };")).toBe(0);
});

it("preserves EOF, location tracking, observable callbacks, replacements and cursor errors", async () => {
  const rows = Array.from({ length: 13 }, (_, index) => "row" + index);
  const subject =
    input + rows.map((row, i) => "export function " + row + "() { return +witness(" + i + "); }").join("\n");
  const driver =
    "import { " +
    rows.join(", ") +
    ' } from "./subject.mjs";\n' +
    rows.map((row, i) => "export function count" + i + "(): number { return +" + row + "(); }").join("\n");
  const result = await compileMulti({ "subject.mjs": subject, "driver.ts": driver }, "driver.ts", {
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
  expect(Buffer.from(result.binary).includes("js.object.scan-proven-trivia")).toBe(true);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  for (const [i] of rows.entries()) {
    const expected = runInNewContext('"use strict";\n' + input + "\nwitness(" + i + ");");
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    expect((exports["count" + i] as () => number)(), "variant " + i).toBe(expected);
  }
}, 60_000);
