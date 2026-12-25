// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9513) How many operations of a program have a proven, a guessed or no known type. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { typedOperations } from "../src/compiler/typed-operations.js";
import { formatPerformanceReport } from "../src/ir/text/format-performance-report.js";
import { ts } from "../src/ts-api.js";

async function reported(source: string) {
  const program = { files: { "program.js": source }, entry: "program.js" };
  const built = await compilePreparedBenchmark(program, { target: "standalone", performanceReport: true });
  if (!built.ok) throw new Error(built.error);
  return built.reported!;
}

/** The text of each operation with what is known of its types. */
async function proofs(source: string): Promise<Record<string, string>> {
  const { operations } = await reported(source);
  const starts = source.split("\n").reduce<number[]>((all, line) => [...all, all.at(-1)! + line.length + 1], [0]);
  return Object.fromEntries(
    operations.map(({ line, column, end, proof }) => [source.slice(starts[line - 1]! + column - 1, end), proof]),
  );
}

describe("#9513 which operations need a type", () => {
  const operationsOf = (text: string) => {
    const source = ts.createSourceFile("a.js", text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    return typedOperations(source).map(({ node, operands }) => [
      node.getText(),
      ...operands.map((operand) => operand.getText()),
    ]);
  };

  it.each([
    ["a + b", [["a + b", "a", "b"]]],
    ["a.b", [["a.b", "a"]]],
    ["a[b]", [["a[b]", "a", "b"]]],
    ["f(x)", [["f(x)", "f"]]],
    ["a.f(x)", [["a.f(x)", "a"]]],
    ["(a.f)(x)", [["(a.f)(x)", "a"]]],
    ["a.b = c", [["a.b = c", "a"]]],
    ["a.b += c", [["a.b += c", "a", "a.b", "c"]]],
    ["a.b ??= c", [["a.b ??= c", "a"]]],
    ["a++", [["a++", "a"]]],
    ["delete a.b", [["delete a.b", "a"]]],
    ["if (a) b", [["if (a) b", "a"]]],
    ["var { x } = a", [["var { x } = a", "a"]]],
  ])("counts %s once", (text, expected) => expect(operationsOf(text)).toEqual(expected));

  it.each(["a = b", "a ?? b", "typeof a === 'x'", "a == null", "a !== undefined", "-1", "a, b", "({ a })", "a ||= b"])(
    "does not count %s",
    (text) => expect(operationsOf(text)).toEqual([]),
  );

  it("asks the question of a condition once", () => {
    expect(operationsOf("if (a < b) c")).toEqual([["a < b", "a", "b"]]);
    expect(operationsOf("if (a && !b) c")).toEqual([
      ["a && !b", "a"],
      ["!b", "b"],
    ]);
    expect(operationsOf("x = a && b")).toEqual([["a && b", "a"]]);
    expect(operationsOf("if (a && b) c")).toEqual([["a && b", "a", "b"]]);
  });
});

describe("#9513 what is known of them", { timeout: 60_000 }, () => {
  it("tells proven, guessed and dynamic operations apart", async () => {
    const found = await proofs(`const table = [1, "2", { x: 3 }, null];
export function run(n) {
  let sum = 0;
  for (let i = 0; i < 10; i++) sum = sum + i * 3;
  const value = table[Number(n) | 0];
  const next = value - 1;
  const name = value.name;
  return sum + next + String(name).length;
}
`);
    expect(found).toMatchObject({
      "i < 10": "proven",
      "i++": "proven",
      "sum + i * 3": "proven",
      "value - 1": "guessed",
      "value.name": "dynamic",
    });
  });

  it("takes an operation at its worst where it was copied", async () => {
    const found = await proofs(`function twice(x) { return x * 2; }
const values = [1, "2", {}];
export function run(n) { return twice(3) + twice(values[Number(n) | 0]); }
`);
    expect(found["x * 2"]).not.toBe("proven");
  });

  it("says the shares in the report, which make 100 % together", async () => {
    const { report, operations } = await reported(`const table = [1, "2", { x: 3 }];
export function run(n) { return table[Number(n) | 0].x; }
`);
    expect(report.types.proven + report.types.guessed + report.types.dynamic).toBe(operations.length);
    const [, ...shares] = /types: (\d+) % proven, (\d+) % guessed, (\d+) % dynamic/.exec(
      formatPerformanceReport(report),
    )!;
    expect(shares.reduce((sum, share) => sum + Number(share), 0)).toBe(100);
  });
});
