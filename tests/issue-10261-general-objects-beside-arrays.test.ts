// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #10261: a program without structs keeps its bodies for direct calls beside three times as many accesses of general objects. */
import { expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { runProgram } from "./helpers/prepared-program-answers.js";

/** A getter without a body for direct calls keeps the instances of `Reader` general objects. */
const program = (reads: number): string => `
class Reader {
  constructor(end) { this.at = 0; this.end = end; this.sum = 0; }
  get rest() { return this.end - this.at + arguments.length; }
  step(table) {
    const at = this.at % 5;
    this.sum = (this.sum + ${Array<string>(reads).fill("table[at]").join(" + ")}) % 1000003;
    this.at = this.at + 1;
    return this.at < this.end;
  }
}
export function run() {
  const table = [3, 1, 4, 1, 5], reader = new Reader(9);
  let more = true;
  while (more) more = reader.step(table) && reader.step(table);
  return reader.sum + reader.rest;
}`;

it.each([
  ["has them", 5, true],
  ["has none where nearly all accesses are of general objects", 1, false],
])("%s", async (_, reads, has) => {
  const { values, binary } = await runProgram(typedEntryProgram(program(reads), [{ name: "run", arity: 0 }]), ["run"], {
    target: "standalone",
    preserveNames: true,
  });
  const taken = [3, 1, 4, 1, 5, 3, 1, 4, 1].reduce((sum, each) => sum + each * reads, 0);
  expect(values).toEqual([taken]);
  expect(Buffer.from(binary).includes("__body_0")).toBe(has);
});
