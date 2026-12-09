// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { expect, it, vi } from "vitest";
import * as runtime from "../src/runtime/wasmgc/values/advance-ascii-prefix-body.js";
import { planAsciiTerminatedLoop } from "../src/ir/analysis/ascii-prefix-loop.js";
import {
  compileMulti,
  requiredPreparedAbortBodies,
  requiredPreparedEmission,
} from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";

const source = String.raw`
function lineBreak(ch) { return ch === 10 || ch === 13; }
var Scanner = function() { this.input = "abc?"; this.pos = 0; this.trace = 0; };
var methods = Scanner.prototype;
methods.scan = function(quote) {
  var escapes = 0;
  for (;;) {
    if (this.pos >= this.input.length) { return -1; }
    var ch = this.input.charCodeAt(this.pos);
    if (ch === quote) { break; }
    if (ch === 92) {
      this.pos += 2;
      escapes++;
    } else if (ch > 127) {
      this.pos++;
      this.trace += 7;
    } else {
      if (lineBreak(ch)) { return -2; }
      ++this.pos;
    }
  }
  return this.pos * 10 + escapes;
};
function witness(row) {
  /** @type {any} */ var scan = new Scanner();
  var delimiter = row === 13 ? "63" : 63;
  if (row === 1) scan.input = "?";
  if (row === 2) scan.input = "abc";
  if (row === 3) scan.input = "a\\u?";
  if (row === 4) scan.input = "a\n?";
  if (row === 5) scan.input = "aé?";
  if (row === 6) scan.pos = -1;
  if (row === 7) scan.pos = 5;
  if (row === 8) Object.defineProperty(scan, "pos", { writable: false });
  if (row === 9) {
    var actual = 0;
    Object.defineProperty(scan, "pos", {
      get: function() { this.trace++; return actual; },
      set: function(value) { this.trace++; actual = value; },
    });
  }
  if (row === 10) Object.defineProperty(scan, "input", {
    get: function() { this.trace++; return "a?"; },
  });
  if (row === 11) Object.defineProperty(String.prototype, "charCodeAt", {
    get: function() { scan.trace++; return function() { return 63; }; },
  });
  if (row === 12) { scan.input = "aé"; delimiter = 233; }
  if (row === 14) delimiter = NaN;
  if (row === 15) scan.input = "abc" + "?";
  if (row === 16) { delete scan.pos; methods.pos = 0; }
  if (row === 17) { scan.input = "\\?"; delimiter = 92; }
  if (row === 18) { scan.input = "\n?"; delimiter = 10; }
  try { return scan.scan(delimiter) + 100 * scan.trace; }
  catch (error) { if (error instanceof TypeError) return -700; throw error; }
}
`;

function planCount(subject: string): number {
  const file = ts.createSourceFile(
    "literal.mjs",
    subject + "\nexport {};",
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.JS,
  );
  let count = 0;
  function visit(node: ts.Node) {
    if (ts.isForStatement(node) && planAsciiTerminatedLoop(node)) count++;
    ts.forEachChild(node, visit);
  }
  visit(file);
  return count;
}

it("requires a closed ASCII continuation and an unobserved character binding", () => {
  expect(planCount(source)).toBe(1);
  expect(planCount(source.replace("return this.pos * 10 + escapes;", "return ch;"))).toBe(0);
  expect(planCount(source.replace("++this.pos;", "this.trace++; ++this.pos;"))).toBe(0);
  expect(planCount(source.replace("if (ch === quote)", "if (ch == quote)"))).toBe(0);
  expect(planCount(source + "\nlineBreak = function() { return false; };")).toBe(0);
  expect(planCount(source.replace("methods.scan = function(quote)", "methods.scan = function lineBreak(quote)"))).toBe(
    0,
  );
  const method = source.indexOf("methods.scan");
  const witness = source.indexOf("function witness", method);
  const decoy = source
    .slice(method, witness)
    .replace(/\bch\b/g, "lineBreak")
    .replace("var lineBreak", "let lineBreak")
    .replace("this.pos += 2;", "decoy(lineBreak); this.pos += 2;");
  const shadowed =
    'import { lineBreak as decoy } from "./decoy.mjs";\n' + source.slice(0, method) + decoy + source.slice(witness);
  expect(planCount(shadowed)).toBe(0);
  const wrapInScope = (binding: string) =>
    source.slice(0, method) + "{ " + binding + "; " + source.slice(method, witness) + " }" + source.slice(witness);
  expect(planCount(wrapInScope("function lineBreak(ch) { return true; }"))).toBe(0);
  expect(planCount(wrapInScope("using lineBreak = { [Symbol.dispose]() {} }"))).toBe(0);

  expect(planCount(source.replace("ch > 127", "this.observe(ch)"))).toBe(0);
  expect(planCount(source.replace("return -1; }", "return -1; } else { this.trace++; }"))).toBe(0);
});

it("keeps escape, syntax, accessor and replaced-method paths live", async () => {
  const rows = Array.from({ length: 19 }, (_, i) => "row" + i);
  const subject =
    source + rows.map((name, i) => "export function " + name + "() { return +witness(" + i + "); }").join("\n");
  const driver =
    "import { " +
    rows.join(", ") +
    ' } from "./literal.mjs";\n' +
    rows.map((name, i) => "export function count" + i + "(): number { return +" + name + "(); }").join("\n");
  const compile = () =>
    compileMulti({ "literal.mjs": subject, "driver.ts": driver }, "driver.ts", {
      backend: "wasmgc",
      target: "standalone",
      deferTopLevelInit: true,
      optimize: false,
      emitWat: true,
      allowJs: true,
      sourceMap: false,
      skipSemanticDiagnostics: true,
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    });
  const result = await compile();
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(requiredPreparedAbortBodies(result)).toEqual([]);
  const functions = result.wat!.split(/^ {2}\(func /m).slice(1);
  const index = functions.findIndex((body) =>
    body.split("\n", 1)[0]?.includes("source-objects:js.object.scan-ascii-terminator"),
  );
  expect(index).toBeGreaterThanOrEqual(0);
  expect(functions[index]).toContain("array.get_u");
  expect(functions[index]).toContain("struct.set");
  const edge = new RegExp(`call ${index}\\s*$`, "m");
  expect(functions.some((body, i) => i !== index && edge.test(body))).toBe(true);
  const module = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(module)).toEqual([]);
  for (const [i] of rows.entries()) {
    const expected = runInNewContext('"use strict";\n' + source + "\nwitness(" + i + ");");
    const { exports } = new WebAssembly.Instance(module);
    (exports.__module_init as () => void)();
    expect((exports["count" + i] as () => number)(), "variant " + i).toBe(expected);
  }
  const original = runtime.buildAdvanceAsciiPrefixDefinition;
  const spy = vi.spyOn(runtime, "buildAdvanceAsciiPrefixDefinition").mockImplementation((operands, mode) => {
    const emitted = original(operands, mode);
    if (mode.kind !== "terminator") return emitted;
    const [guard, miss] = emitted.body;
    if (guard?.op !== "block" || !miss || guard.body.at(-1)?.op !== "return")
      throw new Error("expected the proved terminal return");
    return { ...emitted, body: [{ ...guard, body: [...guard.body.slice(0, -1), { op: "unreachable" }] }, miss] };
  });
  try {
    const counted = await compile();
    if (!counted.success) throw new Error(JSON.stringify(counted.errors));
    for (const i of [0, 3, 10]) {
      const expected = runInNewContext('"use strict";\n' + source + "\nwitness(" + i + ");");
      const { exports } = new WebAssembly.Instance(new WebAssembly.Module(counted.binary as BufferSource));
      (exports.__module_init as () => void)();
      const run = exports["count" + i] as () => number;
      if (i === 0) expect(run).toThrow(WebAssembly.RuntimeError);
      else expect(run()).toBe(expected);
    }
  } finally {
    spy.mockRestore();
  }
}, 60_000);
