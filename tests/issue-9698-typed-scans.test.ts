// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9698: the loops of a scanner whose `this` is a struct move its cursor in one tight loop. */
import { describe, expect, it, vi } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import * as scans from "../src/ir/strings/typed-scan.js";
import { ts } from "../src/ts-api.js";
import { expected, type ProgramTarget, runProgram } from "./helpers/prepared-program-answers.js";

/** `prepare` runs before the first scan. */
const scanner = (prepare = "") => String.raw`
function isWord(code, later) { return code < 65 ? code === 36 : code < 91 ? true : code < 97 ? code === 95 : code < 123; }
function isNewLine(code) { return code === 10 || code === 13 || code === 0x2028 || code === 0x2029; }
var Scanner = function (input) { this.input = input; this.pos = 0; this.lines = 0; };
var pp = Scanner.prototype, reads = 0;
pp.codeAt = function (at) { return this.input.charCodeAt(at); };
pp.code = function () { return this.codeAt(this.pos); };
pp.word = function () {
  var isPlain = true, later = false;
  while (this.pos < this.input.length) {
    var ch = this.code();
    if (isWord(ch, later)) { this.pos += 1; }
    else if (ch === 92) { this.lines += isPlain ? 1000 : 2000; this.pos += 2; }
    else { break; }
    isPlain = false;
  }
  return isPlain ? 1 : 2;
};
pp.space = function () {
  loop: while (this.pos < this.input.length) {
    var ch = this.input.charCodeAt(this.pos);
    switch (ch) {
      case 32: case 160: ++this.pos; break;
      case 13: if (this.input.charCodeAt(this.pos + 1) === 10) { ++this.pos; }
      case 10: case 8232: ++this.pos; ++this.lines; break;
      default: if (ch > 8 && ch < 14) { ++this.pos; } else { break loop; }
    }
  }
};
pp.text = function (quote) {
  for (;;) {
    if (this.pos >= this.input.length) { return -1; }
    var ch = this.input.charCodeAt(this.pos);
    if (ch === quote) { break; }
    if (ch === 92) { this.pos += 2; this.lines += 7; }
    else { if (isNewLine(ch)) { return -2; } ++this.pos; }
  }
  return this.pos++;
};
var inputs = ["", "a", "abc_$ xyz", "ab\\cd e", "\\", "  \t a", " \r\n\r \n\u2028\xa0x", "é", "abé", "'it'", "'it", "'a\\'b' c",
  "'a\nb'", "x".repeat(70) + " " + "'" + "y".repeat(65) + "'", "@@", "a@", "~b", "\x7f", "'\x7fé\u2029'"];
var starts = [0, 1, 3, 1000, -1, 0.5, NaN, 4294967296, Infinity, -0];
var quotes = [39, 34, 92, 10, 233, NaN, 39.5, -1, 65575, 128, 98];
export function run() {
  ${prepare}
  var hash = 7;
  function add(value) {
    hash = (hash * 31 + (value - value === 0 ? value * 8 : value === value ? 3 : 5)) % 1000003;
  }
  for (var i = 0; i < inputs.length; i++) for (var j = 0; j < starts.length; j++) {
    var one = new Scanner(inputs[i] + (j % 2 ? " end" : ""));
    one.pos = +starts[j];
    add(one.word()); add(one.pos); one.space(); add(one.pos); add(one.lines);
    // A text that starts at NaN never ends.
    for (var k = 0; k < quotes.length && starts[j] === starts[j]; k++) {
      var two = new Scanner(inputs[i] + "");
      two.pos = +starts[j];
      add(two.text(+quotes[k])); add(two.pos); add(two.lines);
    }
  }
  add(reads);
  return hash;
}`;

/** The same method, from a getter that counts its reads. */
const getter = (holder: string, name: string): string =>
  `var original = ${holder}.${name};
  Object.defineProperty(${holder}, "${name}", { get: function () { reads++; return original; } });`;

const TARGETS: readonly ProgramTarget[] = ["standalone", "linear"];

/** The methods of the last program whose loops scan. */
const scanning = new Set<string>();
const { emitTypedScan } = scans;
vi.spyOn(scans, "emitTypedScan").mockImplementation((b, sites, receiver, cursor, sets) => {
  const scan = emitTypedScan(b, sites, receiver, cursor, sets);
  const method = ts.findAncestor(cursor.position, ts.isFunctionExpression)!.parent as ts.BinaryExpression;
  if (scan) scanning.add((method.left as ts.PropertyAccessExpression).name.text);
  return scan;
});

describe.each(TARGETS)("#9698 scans of a struct's text on %s", { timeout: 60_000 }, (target) => {
  it.each([
    ["as in the engine", "", "space text word"],
    ["with another charCodeAt", "String.prototype.charCodeAt = function (i) { return i > 4 ? 39 : 97; };", ""],
    ["with another method of the reader", "pp.code = function () { return 32; };", "space text"],
    ["with a method of its own", "Scanner.prototype.codeAt = function (at) { return at ? 92 : 65; };", "space text"],
    ["with a getter of the reader", getter("pp", "code"), ""],
    ["with a getter of charCodeAt", getter("String.prototype", "charCodeAt"), ""],
    ["with an input that is no text", "inputs = [{ length: 3, charCodeAt: function (i) { return 97 + i; } }];", ""],
  ])("move the cursor %s", async (_, prepare, methods) => {
    scanning.clear();
    const source = prepare.includes("inputs")
      ? scanner(prepare).replace(/inputs\[i\] \+ [^;]*\);/g, "inputs[i]);")
      : scanner(prepare);
    const program = typedEntryProgram(source, [{ name: "run", arity: 0 }]);
    const { values } = await runProgram(program, ["run"], { target });
    const hash = expected(source);
    expect(hash).toSatisfy(Number.isFinite);
    expect(values).toEqual([hash]);
    expect([...scanning].sort().join(" ")).toBe(methods);
  });
});
