// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9513) How many operations of a program have a proven, a guessed or no known type. */
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark } from "../src/benchmarks/prepared-compile.js";
import { typedOperations } from "../src/compiler/typed-operations.js";
import { formatPerformanceReport } from "../src/ir/text/format-performance-report.js";
import type { IrInstr } from "../src/ir/core/nodes.js";
import { atPlaceOf } from "../src/ir/program/expansion-places.js";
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
  const starts = [0, ...[...source.matchAll(/\n/g)].map(({ index }) => index + 1)];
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
    ["var { x } = a;", [["var { x } = a", "a"]]],
    ["(a.b) = c", [["(a.b) = c", "a"]]],
    ["(a.b)++", [["(a.b)++", "a", "a.b"]]],
    ["[...a, b]", [["[...a, b]", "a"]]],
    ["f(b, ...a)", [["f(b, ...a)", "f", "a"]]],
    ["new F(...a)", [["new F(...a)", "F", "a"]]],
    ["({ ...a })", [["{ ...a }", "a"]]],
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

  it("takes a guess for one that the optimizer splits into two questions", async () => {
    const found = await proofs(`const values = [1, "2", 3, null];
export function run(n) {
  const v = values[Number(n) | 0], w = values[(Number(n) + 1) | 0];
  let sum = 0;
  for (const value of values) sum += value;
  return v + w + 1 + sum;
}
`);
    expect(found).toMatchObject({ "v + w": "guessed", "v + w + 1": "guessed", "sum += value": "guessed" });
  });

  // Each on a value that nothing is known of, so the lowering has work to do and has to say where it belongs.
  const FORMS = [
    "a + a",
    "a < a",
    "a == b",
    "a === b",
    "a & a",
    "-a",
    "!a",
    "o.x",
    "o[k]",
    "o.f()",
    "f(a)",
    "new C(a)",
    "o.x = 3",
    "(o.y) = 3",
    "o[k] = 3",
    "o.x += 2",
    "o.x++",
    "delete o.z",
    "k in o",
    "o instanceof C",
    "`${a}`",
    "[...l]",
    "f(...l)",
    "({ ...o }).x",
    "a ? 1 : 2",
    "a && b",
    "a || b",
  ];
  const STATEMENTS = [
    "const { x } = o",
    "const [first] = l",
    "for (const e of l) seen++;",
    "for (const e in o) seen++;",
    "if (a) seen++;",
    "while (b) b = null;",
    "do if (seen++ > 9) break; while (b);",
    "for (; b; ) b = null;",
    "switch (a) { case 1: seen++; }",
  ];
  it("finds every form of an operation in a compiled program", async () => {
    const calls = [...FORMS, ...STATEMENTS].map(
      (_, index) => `f${index}(v[n | 0], v[n & 3], v[n % 3], v[n >> 1], v[n >>> 1], v[n - 1], v[n - 2])`,
    );
    const bodies = [
      ...FORMS.map((form) => `return ${form};`),
      ...STATEMENTS.map((form) => `${form.replace(/;?$/, ";")} return seen;`),
    ];
    const found = await proofs(`class C { constructor(x) { this.x = x; } f() { return this.x; } }
const v = [1, "x", new C(2), [1, 2], (x) => x, C, null];
let seen = 0;
${bodies.map((body, index) => `function f${index}(a, b, o, k, l, f) { ${body} }`).join("\n")}
export function run(n) { return [${calls.join(", ")}].length + seen; }
`);
    const expected = [...FORMS, ...STATEMENTS].map((form) => (form.startsWith("({") ? "{ ...o }" : form));
    expect(expected.filter((form) => !["guessed", "dynamic"].includes(found[form]!))).toEqual([]);
  });

  it("takes calls of bodies that classes got, and objects behind a test for null, for proven (#10784)", async () => {
    const found = await proofs(`class Item {
  constructor(v) { this.v = v; this.next = null; }
  sum(n) {
    let s = 0;
    for (let i = 0; i < n; i++) s += this.v * i;
    for (let i = 0; i < n; i++) s -= this.v;
    return s;
  }
}
let list = null;
export function run(n) {
  for (let i = 0; i < 10; i++) { const made = new Item(i); made.next = list; list = made; }
  return list.next.sum(3) + list.sum(4);
}
`);
    expect(found).toMatchObject({
      "new Item(i)": "proven",
      "list.next": "proven",
      "list.next.sum(3)": "proven",
      "list.sum(4)": "proven",
    });
  });

  it("counts what only code that throws does, and helpers of the compiler as general (#10784)", async () => {
    const found = await proofs(`const table = [1, "2", { x: 3 }, null];
export function run(n) {
  const value = table[Number(n) | 0];
  if (n > 9) throw new Error(value.name);
  return value.x;
}
`);
    expect(found).toMatchObject({ "value.name": "dynamic", "new Error(value.name)": "guessed", "value.x": "dynamic" });
  });

  it("counts what a function does that always throws (#10784)", async () => {
    const found = await proofs(`const keys = ["a", 1, "b"], list = [1, 2, 3];
export function fail(o, k) { throw o[k]; }
export function run(n) {
  let s = 0;
  for (let i = 0; i < 99; i++) { try { fail(list, i % 3); } catch (e) { s += e; } }
  return s + keys.length;
}
`);
    expect(found["o[k]"]).toBe("dynamic");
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

describe("#9513 the place of an instruction that others replace", () => {
  it("goes to all that have none, also inside a branch", () => {
    const [site, own] = [
      { line: 3, column: 4 },
      { line: 5, column: 6 },
    ];
    const test = { kind: "if", then: [{ kind: "const" }], else: [{ kind: "const", site: own }] };
    const expanded = atPlaceOf({ kind: "call", site } as unknown as IrInstr, [test] as unknown as IrInstr[]);
    expect(expanded).toEqual([{ ...test, site, then: [{ kind: "const", site }] }]);
  });
});
