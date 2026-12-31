// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// A write to a `const` binding (`++`/`--`, `=`, `op=`) is a TypeScript error
// that still emits code, and at run time it throws TypeError.
import { describe, expect, it } from "vitest";
import { compile } from "../src/index.js";

const UPDATES = ["locked++", "++locked", "locked--", "--locked"] as const;
/** Assignment writes in every position the selector admits for a local: statement, chain, value, loop update. */
const ASSIGNMENTS = [
  "locked = 5",
  "locked += 2",
  "locked *= 2",
  "x = locked = 5",
  "x = (locked = 5)",
  "for (let i = 0; i < 2; locked += 1) { i++; }",
] as const;

interface Outcome {
  readonly init: "ok" | "threw";
  readonly value?: number;
}

async function run(source: string): Promise<Outcome> {
  const result = await compile(source, {
    fileName: "ir-const-update-refusal.ts",
    deferTopLevelInit: true,
  });
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, result.importObject);
  const exports = instance.exports as Record<string, () => number>;
  try {
    exports.__module_init?.();
  } catch {
    return { init: "threw" };
  }
  return { init: "ok", value: exports.probe!() };
}

/** A top-level update: the TypeError leaves `__module_init`, so `after` is never written. */
const topLevel = (kind: string, update: string) => `${kind} locked: number = 1;
let after: number = 0;
${update};
after = 1;
export function probe(): number { return after * 10 + locked; }`;

/** A function-local write, caught: 100 for a TypeError, plus the final values. Untyped, it is the JS node runs. */
const localBody = (kind: string, write: string, type = "") => `${kind} locked${type} = 3;
  let caught = 0;
  let x = 0;
  try { ${write} } catch (e) { caught = e instanceof TypeError ? 100 : 200; }
  return caught + locked * 10 + x;`;
const inFunction = (kind: string, write: string) =>
  `function work(): number {\n  ${localBody(kind, write, ": number")}\n}\nexport function probe(): number { return work(); }`;
const nodeAnswer = (kind: string, write: string): number => new Function(localBody(kind, write))() as number;

describe("a write to a const", () => {
  it.each(UPDATES)("a module const: `%s` throws out of the initializer", async (update) => {
    const outcome = await run(topLevel("const", update));
    expect(outcome.init).toBe("threw");
  });

  it.each(UPDATES)("a module let: `%s` still updates", async (update) => {
    const outcome = await run(topLevel("let", update));
    expect(outcome).toMatchObject({ init: "ok", value: 10 + (update.includes("++") ? 2 : 0) });
  });

  it.each([...UPDATES, ...ASSIGNMENTS])("a function-local const: `%s` throws TypeError", async (write) => {
    const outcome = await run(inFunction("const", write));
    expect(outcome).toMatchObject({ init: "ok", value: nodeAnswer("const", write) });
  });

  it.each([...UPDATES, ...ASSIGNMENTS])("a function-local let: `%s` still writes", async (write) => {
    const outcome = await run(inFunction("let", write));
    expect(outcome).toMatchObject({ init: "ok", value: nodeAnswer("let", write) });
  });

  it("a function-local var still updates", async () => {
    const outcome = await run(inFunction("var", "locked++"));
    expect(outcome).toMatchObject({ init: "ok", value: nodeAnswer("var", "locked++") });
  });

  it("a const for-loop incrementor throws on its first step", async () => {
    const source = `function work(): number {
  let caught = 0;
  let steps = 0;
  try { for (const i = 0; i < 3; i++) { steps += 1; } } catch (e) { caught = e instanceof TypeError ? 100 : 200; }
  return caught + steps;
}
export function probe(): number { return work(); }`;
    const outcome = await run(source);
    expect(outcome).toMatchObject({ init: "ok", value: 101 });
  });

  it("a const captured by a nested function throws there", async () => {
    const source = `function work(): number {
  const locked: number = 3;
  let caught = 0;
  function bump(): void { locked++; }
  try { bump(); } catch (e) { caught = e instanceof TypeError ? 100 : 200; }
  return caught + locked;
}
export function probe(): number { return work(); }`;
    const outcome = await run(source);
    expect(outcome).toMatchObject({ init: "ok", value: 103 });
  });

  // Review round 1: a const bound by a destructuring pattern is a const too.
  it.each([
    ["a for-of head pattern leaf", "for (const [a, b] of rows) { s = a + b; a = 5; }", 103],
    ["a declaration pattern leaf", "const [a] = rows[0]!; s = a; a = 5;", 101],
    ["an object pattern leaf, ++", "const { a } = { a: 1 }; s = a; a++;", 101],
  ])("%s: the write throws TypeError", async (_, write, expected) => {
    const source = `function work(rows: number[][]): number {
  let caught: number = 0;
  let s: number = 0;
  try { ${write} } catch (e) { caught = e instanceof TypeError ? 100 : 200; }
  return caught + s;
}
export function probe(): number { return work([[1, 2]]); }`;
    const outcome = await run(source);
    expect(outcome).toMatchObject({ init: "ok", value: expected });
  });

  // #8896 gap: an object pattern on an array.
  it("the length of an array as a pattern leaf", async () => {
    const source = `export function probe(): number { const { length: a } = [1, 2]; return a; }`;
    expect(await run(source)).toMatchObject({ init: "ok", value: 2 });
  });

  // Review round 1: a catch parameter shadowing a module const is its own binding.
  it("a catch parameter shadowing a module const is not a const write", async () => {
    const source = `const x: number = 1;
let r: number = 0;
function work(): number { try { throw "q"; } catch (x) { x = "z"; r = 5; } return r; }
export function probe(): number { return work() * 10 + x; }`;
    const outcome = await run(source);
    expect(outcome).toMatchObject({ init: "ok", value: 51 });
  });

  // Review round 2: node answers 100 for both.
  it.each([
    [
      "a const from an earlier switch case",
      "switch (k) { case 0: const a: number = 1; case 1: try { a = 2; } catch (e) { c = 100; } }",
    ],
    [
      "a function expression's own name",
      "const g = function f(): number { f = g; return 0; }; try { g(); } catch (e) { c = 100; }",
    ],
  ])("%s: the write throws TypeError", async (_, body) => {
    const source = `function work(k: number): number { let c = 0; ${body} return c; }
export function probe(): number { return work(0); }`;
    const outcome = await run(source);
    expect(outcome).toMatchObject({ init: "ok", value: 100 });
  });
});
