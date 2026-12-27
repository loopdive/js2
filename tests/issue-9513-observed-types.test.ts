// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9513) What a run in Node shows of the operations of a program. */
import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";

const SOURCE = `const mixed = [1, "2", 3], numbers = [1, 2, 3];
class Base { m() { return 1; } }
class Child extends Base { m() { return super.m() + 1; } }
const [first, second] = [(x) => x, (x) => x + 1];
export function run() {
  const object = { n: 0, inner: { deep: 1 } };
  let text = "", sum = 0, last;
  for (const value of mixed) { text += value; last = value; last++; sum -= last; }
  for (const value of numbers) { sum += value; object.n++; object[value - 1] ??= sum; }
  for (const value of [object, { n: 1 }, object]) sum += value.n;
  for (const f of [first, first, second]) sum += f(1);
  for (const value of [new Base(), new Child()]) sum += value instanceof Base ? 1 : 0;
  const deep = numbers.map(() => object?.inner.deep);
  const lists = [numbers, numbers, mixed].map((list) => [...list]);
  const mapped = [numbers, "ab"].map((list) => [0, ...list]);
  return [text, sum, object.n, deep.length, lists.length, mapped.length, new Child().m()].join();
}
`;

/** In a file of its own, because Node loads each only once. */
const operationAt = (text: string, index: number) => {
  const start = SOURCE.indexOf(text);
  expect(start, text).toBeGreaterThanOrEqual(0);
  const before = SOURCE.slice(0, start).split("\n");
  const [line, column] = [before.length, before.at(-1)!.length + 1];
  return { file: `program-${index}.mjs`, line, column, end: start + text.length, proof: "dynamic" as const };
};

const CASES = [
  ["sum += value", 3, "keeps its types"],
  ["text += value", 3, "changes"],
  ["last++", 3, "changes"],
  ["sum -= last", 3, "keeps its types"],
  ["object.n++", 3, "changes"],
  ["value.n", 3, "changes"],
  ["f(1)", 3, "changes"],
  ["value instanceof Base", 2, "changes"],
  ["numbers.map(() => object?.inner.deep)", 1, "ran once"],
  ["object?.inner", 3, "keeps its types"],
  ["object?.inner.deep", 3, "not known"],
  ["super.m()", 1, "ran once"],
  ["[...list]", 3, "keeps its types"],
  ["[0, ...list]", 2, "changes"],
] as const;

/** Runs in a process of its own: the test runner has its own way to import a module, which passes by Node's hooks. */
const SCRIPT = `import { observedTypes } from "./scripts/package-modules/observed-types.mts";
const { source, operations } = JSON.parse(process.argv[1]);
const seen = [];
for (const operation of operations) {
  let result;
  const program = { files: { [operation.file]: source }, entry: operation.file };
  const { runs, repeated, guessable } = await observedTypes(program, [operation], operation.file, (exports) => {
    result = exports.run();
  });
  seen.push({ result, runs: runs.dynamic, repeated, guessable });
}
console.log(JSON.stringify(seen));`;

it("tells how often operations run, and whether their operands keep their types", () => {
  const input = JSON.stringify({ source: SOURCE, operations: CASES.map(([text], index) => operationAt(text, index)) });
  const args = ["--import", "tsx", "--input-type=module", "-e", SCRIPT, input];
  const seen = JSON.parse(execFileSync(process.execPath, args, { encoding: "utf8" }));
  const expected = CASES.map(([, runs, verdict]) => ({
    result: "123,10,3,3,3,2,2",
    runs,
    repeated: Number(verdict === "changes" || verdict === "keeps its types"),
    guessable: Number(verdict === "keeps its types"),
  }));
  expect(seen).toEqual(expected);
}, 60_000);
