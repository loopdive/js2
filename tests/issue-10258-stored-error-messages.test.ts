// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10258) A program holds the messages of its errors as text, and makes their strings when it makes the errors.
import { expect, it } from "vitest";
import { typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { expected, runProgram } from "./helpers/prepared-program-answers.js";

const OWN = "a message of the program with é, € and 😀 in it";
const READ = "a message that the program also reads as a text";

/** Each message twice: the second time, the program has made its string before. The answer is a hash of them all. */
const PROGRAM = `
const makers = [
  () => { throw new RangeError("${OWN}"); },
  () => { throw new Error("${READ}"); },
  () => { null.field; },
  () => { [].reduce((sum) => sum); },
];
export function run() {
  let seen = "${READ}";
  for (let round = 0; round < 2; round++)
    for (const make of makers) try { make(); } catch (error) { seen += error.name + ": " + error.message; }
  let hash = seen.length;
  for (let at = 0; at < seen.length; at++) hash = (hash * 31 + seen.charCodeAt(at)) | 0;
  return hash;
}`;

it("has the messages of its errors, the first time and later", async () => {
  const { values, binary } = await runProgram(typedEntryProgram(PROGRAM, [{ name: "run", arity: 0 }]), ["run"], {
    target: "standalone",
  });
  expect(values).toEqual([expected(PROGRAM)]);
  const held = binary.toString();
  // Up to the characters that the module holds in another form than a file.
  expect(held.includes(OWN.slice(0, 29))).toBe(true);
  // Code that reads a text for anything else reads a constant.
  expect(held.includes(READ)).toBe(false);
});
