// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { ts } from "../src/ts-api.js";
import { planAsciiPrefix } from "../src/ir/analysis/ascii-prefix-loop.js";
import { compileMulti, requiredPreparedEmission } from "../src/test262/test262-prepared-entry.js";

const subject =
  `
function isWord(unit, ignored) { return unit >= 97 && unit <= 122; }
var Scanner = function(stream) { this.stream = stream; this.index = 0; };
var methods = Scanner.prototype;
methods.code = function(i) { return this.stream.charCodeAt(i); };
methods.current = function() { return this.code(this.index); };
methods.consume = function() {
  var already = true, mode = 42;
  while (this.index < this.stream.length) {
    var unit = this.current();
    if (isWord(unit, mode)) { this.index += 1; }
    else if (unit === 92) { return this.index + (already ? 100 : 200); }
    else { break; }
    already = false;
  }
  return this.index;
};
/**
 * @param {number} select
 * @returns {number}
 */
function witness(select) {
  var scanner = new Scanner("abc;");
  var lookups = 0, writes = 0;
  if (select === 1) scanner.current = function() { return 59; };
  if (select === 2) {
    Object.defineProperty(scanner, "code", {
      get: function() { lookups++; return function(i) { return i === 2 ? 59 : 97; }; },
    });
  }
  if (select === 3) {
    Object.defineProperty(scanner, "index", {
      get: function() { return writes; }, set: function(value) { writes = value; },
    });
  }
  if (select === 4) scanner.stream = "ab" + String.fromCharCode(92) + "c";
  if (select === 5) scanner.stream = String.fromCharCode(92) + "ab";
  if (select === 6) {
    Object.defineProperty(String.prototype, "charCodeAt", {
      value: function(i) { lookups++; return i === 1 ? 59 : 97; },
      configurable: true, writable: true,
    });
  }
  if (select === 7) {
    Object.defineProperty(scanner, "stream", { get: function() { lookups++; return "ab;"; } });
  }
  if (select === 8) {
    Object.defineProperty(scanner, "index", { writable: false });
    try { scanner.consume(); } catch (e) { return e instanceof TypeError ? -7 : -8; }
  }
  if (select === 9) scanner.stream = "abé";
  if (select === 10) scanner.stream = "ab" + "cd;";
  if (select === 11) scanner.stream = "abcd";
  if (select === 12) scanner.stream = ";abcd";
  if (select === 13) {
    var current = scanner.current;
    Object.defineProperty(scanner, "current", {
      get: function() { lookups++; return current; },
    });
  }
  return +scanner.consume() + lookups * 1000 + writes * 100;
}
` +
  Array.from(
    { length: 14 },
    (_, i) => `/** @returns {number} */ export function row${i}() { return +witness(${i}); }`,
  ).join("\n");
const driver =
  `import { ${Array.from({ length: 14 }, (_, i) => "row" + i).join(", ")} } from "./subject.mjs";
` + Array.from({ length: 14 }, (_, i) => `export function count${i}(): number { return +row${i}(); }`).join("\n");
const opts = {
  backend: "wasmgc",
  target: "standalone",
  deferTopLevelInit: true,
  optimize: false,
  sourceMap: false,
  allowJs: true,
  skipSemanticDiagnostics: true,
  wholeProgram: { kind: "prepared-program-required", version: 1 },
} as const;

it("checks actual method and property selection before skipping an ASCII prefix", async () => {
  const result = await compileMulti({ "subject.mjs": subject, "driver.ts": driver }, "driver.ts", opts);
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  expect(requiredPreparedEmission(result)?.target).toBe("standalone");
  expect(Buffer.from(result.binary).includes("js.object.advance-ascii-prefix")).toBe(true);
  const compiled = new WebAssembly.Module(result.binary as BufferSource);
  expect(WebAssembly.Module.imports(compiled)).toEqual([]);
  const expected = [3, 0, 3002, 303, 202, 100, 2001, 6002, -7, 2, 4, 4, 0, 4003];
  for (const [i, value] of expected.entries()) {
    const { exports } = new WebAssembly.Instance(compiled);
    (exports.__module_init as () => void)();
    expect((exports["count" + i] as () => number)()).toBe(value);
  }
}, 30_000);

function plans(source: string, character?: number): number {
  const root = ts.createSourceFile("subject.mjs", source, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  let count = 0;
  const visit = (node: ts.Node) => {
    if (ts.isWhileStatement(node)) {
      const plan = planAsciiPrefix(node);
      if (plan && (character === undefined || plan.exit[character >>> 5]! & (1 << (character & 31)))) count++;
    }
    ts.forEachChild(node, visit);
  };
  visit(root);
  return count;
}

it("admits the pure loop and retains cases that can observe extra evaluation", () => {
  expect(plans(subject)).toBe(1);
  expect(plans(subject.replace("return unit >= 97", "return record(unit) && unit >= 97"))).toBe(0);
  expect(
    plans(subject.replace("mode = 42", "mode = 42; let later").replace("isWord(unit, mode)", "isWord(unit, later)")),
  ).toBe(0);
  expect(plans(subject.replace("return this.index;\n};", "return this.index + unit;\n};"))).toBe(0);
  expect(plans(subject.replace("else { break; }", "else { save(function() { return unit; }); break; }"))).toBe(0);
  expect(plans(subject + "\nisWord = function() { return false; };")).toBe(0);
  expect(plans(subject + '\neval("0");')).toBe(0);
  expect(plans(subject + '\n(eval)("0");')).toBe(0);
  expect(plans(subject.replace("unit <= 122;", "unit <= 122; function unit() {}"))).toBe(0);
  expect(plans(subject.replace("this.stream.charCodeAt(i);", "this.stream.charCodeAt(i); function i() {}"))).toBe(0);
});

it("classifies a literal exit while retaining effectful conditions and escape paths", () => {
  expect(plans(subject, 59)).toBe(1);
  expect(plans(subject, 92)).toBe(0);
  expect(plans(subject, 97)).toBe(0);
  expect(plans(subject.replace("else { break; }", "else { note(); break; }"), 59)).toBe(0);
  expect(plans(subject.replace("unit === 92", "isEscape(unit)"), 59)).toBe(0);
});
