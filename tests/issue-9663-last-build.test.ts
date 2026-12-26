// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9663) A process that builds an edited program takes over what the last build made of the functions that stayed. */
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { compile } from "../src/index.js";
import type { IrFunction } from "../src/ir/core/nodes.js";
import { keepLastBuild, useFunctionStore } from "../src/ir/function-objects/function-stage.js";
import { asInLastBuild, remembered } from "../src/ir/function-objects/previous-build.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";

const checksItself = preparedValidationEnabled();

beforeEach(() => setPreparedValidation(false));
afterEach(() => {
  useFunctionStore(undefined);
  setPreparedValidation(checksItself);
});

/** The parts that an edit of one can reach through the others: ranges, inlining, records, recursion, literals. */
const PARTS = {
  limit: "const limit = 12;",
  reader: `function Reader(text) { this.text = text; this.at = 0; }
    Reader.prototype.next = function () { return this.text.charCodeAt(this.at++); };
    Reader.prototype.skip = function (n) { for (let i = 0; i < n; i++) this.next(); return this.at; };`,
  half: "function half(n) { return (n / 2) | 0; }",
  sum: "function sum(n) { let s = 0; for (let i = 0; i < limit; i++) s += half(i * n); return s; }",
  fib: "function fib(n) { return n < 2 ? n : fib(n - 1) + fib(n - 2); }",
  list: "function list(n) { const p = { a: n, b: n + 1 }; const all = [p.a, p.b, 0 / 0]; return all[1] + all.length; }",
  run: `export function run() {
    const reader = new Reader("abcdef");
    return "" + sum(3) + "," + fib(9) + "," + list(4) + "," + reader.skip(3) + "," + reader.next();
  }`,
};

const EDITS: readonly [name: string, edit: Partial<typeof PARTS>][] = [
  ["a constant that a loop ends at", { limit: "const limit = 4294967296 / 100000000;" }],
  ["a result that is no integer any more", { half: "function half(n) { return n / 2; }" }],
  [
    "a function that is too large to be taken in",
    { half: `function half(n) { ${"n = (n * 7 + 1) % 1000;".repeat(40)} return n; }` },
  ],
  ["a recursion through another function", { list: "function list(n) { return n > 0 ? fib(n) + list(n - 1) : 1; }" }],
  ["a new line above", { limit: "// one more\nconst limit = 12;" }],
  ["a new function above", { limit: "function more(n) { return [n, { n }]; } const limit = more(12)[0];" }],
  [
    "a new method",
    { half: "Reader.prototype.back = function () { return --this.at; }; function half(n) { return (n / 2) | 0; }" },
  ],
];

async function build(edit: Partial<typeof PARTS>, target?: "linear"): Promise<Uint8Array> {
  await setImmediate(); // A build holds the thread for seconds, and the test runner has to hear from it in between.
  const source = Object.values({ ...PARTS, ...edit }).join("\n");
  const result = await compile(source, { ir: true, fileName: "input.js", skipSemanticDiagnostics: true, target });
  expect(result.success, result.errors.map(({ message }) => message).join("\n")).toBe(true);
  return result.binary;
}

describe("#9663 a build after an edit", { timeout: 120_000 }, () => {
  it.each(EDITS)("has the bytes of a fresh one: %s", async (_, edit) => {
    const fresh = await build(edit);
    keepLastBuild();
    await build({});
    expect(await build(edit)).toStrictEqual(fresh);
    // Makes each answer of the last build again, and throws where it is another one.
    setPreparedValidation(true);
    expect(await build(edit)).toStrictEqual(fresh);
  });

  it("has the bytes of a fresh one on linear memory", async () => {
    const [, edit] = EDITS[1]!;
    const fresh = await build(edit, "linear");
    keepLastBuild();
    await build({}, "linear");
    expect(await build(edit, "linear")).toStrictEqual(fresh);
  });
});

describe("#9663 the functions of the last build", () => {
  const fn = (value: unknown) => ({ unitId: "unit", name: "f", blocks: [{ value }] }) as unknown as IrFunction;

  it("come back where they are equal, bit by bit", () => {
    const first = fn(NaN);
    asInLastBuild("here", [first]);
    expect(asInLastBuild("elsewhere", [fn(NaN)])[0]).not.toBe(first);
    expect(asInLastBuild("here", [fn(NaN)])[0]).toBe(first);
    asInLastBuild("here", [fn(0)]);
    const negative = fn(-0);
    expect(asInLastBuild("here", [negative])[0]).toBe(negative);
  });

  it("keep a result as long as the facts it goes by hold", () => {
    let runs = 0;
    const step = remembered((given, limit: number) => {
      runs++;
      return limit > 1 ? given : fn(limit);
    });
    const given = fn(1);
    const once = step(given, 1);
    expect(step(given, 1)).toBe(once);
    expect(step(given, 2)).toBe(given);
    expect(runs).toBe(2);
  });

  it("are found out where a step changes something it does not say", () => {
    let hidden = 0;
    const step = remembered(() => fn(hidden++));
    const given = fn(1);
    step(given, undefined);
    setPreparedValidation(true);
    expect(() => step(given, undefined)).toThrow("has another result");
  });
});
