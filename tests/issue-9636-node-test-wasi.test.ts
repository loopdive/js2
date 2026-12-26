// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9636 — Node's `node:test` in a WASI command.

import { describe, expect, it } from "vitest";
import { shippedModule } from "../src/node-library/shipped-modules.js";
import { runOnWasiAndNode } from "./helpers/wasi-and-node.js";

const PROGRAM = `import test, { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert";
const said = [];
before(() => { said.push("before"); });
beforeEach((t) => { said.push("beforeEach " + t.name); });
afterEach(() => { said.push("afterEach"); });
after(() => { said.push("after"); });
test("adds", () => { assert.strictEqual(1 + 1, 2); });
test("waits", async (t) => {
  await new Promise((resolve) => setTimeout(resolve, 5));
  await t.test("inner", () => {});
  t.diagnostic("said");
});
test("skipped", { skip: "why" }, () => {});
test("to do", { todo: true }, () => {});
describe("suite", () => {
  it("one", () => {});
  it("two", (t, done) => { setImmediate(done); });
});
test("counts calls", () => {
  const add = mock.fn((a) => a + 1);
  add(1);
  assert.strictEqual(add.mock.calls[0].result, 2);
});
test("has a clock of its own", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1000 });
  t.mock.timers.tick(5);
  t.assert.strictEqual(Date.now(), 1005);
});
test("fails", () => { assert.deepStrictEqual({ a: 1 }, { a: 2 }); });
test("rejects", async () => { throw new TypeError("no"); });
test("takes too long", { timeout: 10 }, () => new Promise((resolve) => setTimeout(resolve, 200)));
test("throws later", () => {
  setTimeout(() => { throw new Error("late"); }, 1);
  return new Promise((resolve) => setTimeout(resolve, 20));
});
test("throws in a tick", () => {
  process.nextTick(() => { throw new Error("tick"); });
  return new Promise((resolve) => setTimeout(resolve, 20));
});
test("plans", (t) => { t.plan(2); t.assert.ok(true); });
// Where the output of a hook stands among the results differs between the versions of Node.
process.on("exit", (code) => console.log(said.join(", "), "exit", code));
`;

/** Without durations, and without places of calls, which js2 does not keep. */
const comparable = (lines: readonly string[]): string[] =>
  lines
    .filter((line) => !/^\s+at |^test at /.test(line))
    .map((line) =>
      line
        .replace(/\([\d.]+ms\)/, "(ms)")
        .replace(/duration_ms .*/, "duration_ms")
        .replace(/ \{$/, "")
        // Node puts an error without places in brackets.
        .replace(/^(\s+)\[(\w*Error\b.*?)\]?$/, "$1$2")
        .replace(/^(\s+)\]$/, "$1"),
    );

describe("#9636 `node:test`", () => {
  it("is known only by its name with `node:`, and only to a command", () => {
    expect([shippedModule("node:test", true), shippedModule("test", true), shippedModule("node:test", false)]).toEqual([
      "test",
      undefined,
      undefined,
    ]);
  });

  it("reports as in Node", async () => {
    const { wasi, node } = await runOnWasiAndNode(PROGRAM);
    expect(node.lines).toContain("ℹ cancelled 1");
    expect(comparable(wasi.lines)).toEqual(comparable(node.lines));
    expect(wasi.code).toBe(1);
  }, 900_000);
});
