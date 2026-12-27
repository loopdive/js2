// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9445) A realm that holds a legacy static of %RegExp% (`RegExp.input`) remembers the text of the last match, and on
// linear memory with it all that the host's call allocated. A parser whose own field is named `input` holds none.
import binaryen from "binaryen";
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";

const CALLS = 60;

/** Like Acorn: the text in `this.input`, a pattern made at run time, and `constructor` as the name of a method. */
const parser = (read: string): string => `
var word = new RegExp("[a-z]+", "g");
function Parser(input) { this.input = input; this.pos = 0; }
Parser.prototype.isNamed = function (from, name) { return this.input.slice(from, this.pos) === name; };
Parser.prototype.next = function () {
  word.lastIndex = this.pos;
  var found = word.exec(this.input);
  if (!found) return false;
  this.pos = found.index + found[0].length;
  return { from: found.index, isMaker: this.isNamed(found.index, "constructor") };
};
export function run() {
  var text = "";
  for (var i = 0; i < 4000; i++) text += "name" + i + " constructor ";
  var parser = new Parser(text), makers = 0, token;
  while ((token = parser.next())) if (token.isMaker) makers++;
  return makers + ${read};
}`;

/** The memory after the first call of the host and after the last one. */
async function pagesOf(source: string): Promise<{ first: number; last: number; answer: number }> {
  const options = { target: "linear", optimizeLevel: 0 } as never;
  const built = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 0 }]), options);
  if (!built.ok) throw new Error(`${built.stage}: ${built.error}`);
  const module = binaryen.readBinary(built.binary);
  module.setFeatures(binaryen.Features.All);
  module.addMemoryExport("0", "memory");
  const { instance } = await WebAssembly.instantiate(module.emitBinary() as BufferSource, {});
  const { run, memory } = instance.exports as { run(): number; memory: WebAssembly.Memory };
  const pages = Array.from({ length: CALLS }, () => [run(), memory.buffer.byteLength / 2 ** 16] as const);
  return { answer: pages.at(-1)![0], first: pages[1]![1], last: pages.at(-1)![1] };
}

it("the host's calls of a parser take no more memory than the second one", { timeout: 120_000 }, async () => {
  const { answer, first, last } = await pagesOf(parser("0"));
  expect(answer).toBe(4000);
  expect(last).toBe(first);
});

it("a program that reads `RegExp.input` still finds the text", { timeout: 120_000 }, async () => {
  const { answer } = await pagesOf(parser(`(RegExp.input === text ? 0.5 : 0)`));
  expect(answer).toBe(4000.5);
});
