// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9151: the ASCII word scan gets the value of a local whose slot holds a number or nothing, and not its raw bits. */
import { expect, it } from "vitest";
import { compileMulti } from "../src/test262/test262-prepared-entry.js";

// `start` is a number or undefined, and the program has a proven array: only then such a local has a slot of its own.
const SOURCE = `
function isWord(code, astral) { if (code < 128) { return code >= 97 && code <= 122 } return astral }
var Scanner = function Scanner(input, pos) { this.input = String(input); this.marks = []; if (pos) { this.pos = pos; } };
var methods = Scanner.prototype;
methods.unitAt = function(pos) { return this.input.charCodeAt(pos) };
methods.unit = function() { return this.unitAt(this.pos) };
methods.word = function() {
  var word = "", first = true, start = this.pos;
  var astral = this.marks.length === 0;
  while (this.pos < this.input.length) {
    var ch = this.unit();
    if (isWord(ch, astral)) { this.pos += ch <= 65535 ? 1 : 2; }
    else if (ch === 92) { word += this.input.slice(start, this.pos) + "!"; ++this.pos; start = this.pos; }
    else { break }
    first = false;
  }
  return word + this.input.slice(start, this.pos)
};
/** @returns {number} */
export function answer() {
  var words = [new Scanner("+abc d", 1).word(), new Scanner("+ab\\\\cd;", 1).word(), new Scanner("++", 1).word()];
  return +(words.join() === "abc,ab!cd,") + 2 * +(new Scanner("abc").word() === "abc");
}`;

it.each([
  ["wasmgc", "standalone"],
  ["linear", "linear"],
] as const)("scans words from a position that can be missing on %s", { timeout: 120_000 }, async (backend, target) => {
  const wholeProgram = { kind: "prepared-program-required", version: 1 };
  const options = { backend, target, allowJs: true, skipSemanticDiagnostics: true, wholeProgram };
  const result = await compileMulti({ "scan.mjs": SOURCE }, "scan.mjs", options as never);
  expect(result.success, JSON.stringify(result.errors)).toBe(true);
  const { exports } = await WebAssembly.instantiate(await WebAssembly.compile(result.binary), {});
  const program = exports as { __module_init?(): void; answer(): number };
  program.__module_init?.();
  expect(program.answer()).toBe(3);
});
