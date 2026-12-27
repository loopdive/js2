// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";

function compile(body: string, target: "standalone" | "linear" = "standalone") {
  const program = typedEntryProgram(`export function run() { ${body} }`, [{ name: "run", arity: 0 }]);
  return compilePreparedBenchmark(program, { target });
}

it.each(["standalone", "linear"] as const)(
  "keeps hoisted calls and skips unobservable initializers on %s",
  async (target) => {
    const body = `
      let calls = 0;
      function work(input) {
        if (!input) return 1;
        return add(input);
        function add(value) { calls++; return value + 3; }
        let table;
        ((item) => item.key = ++calls)(table || (table = {}));
        const unused = ++calls;
      }
      function fail() {
        throw 5;
        const unused = ++calls;
      }
      function unpack() {
        return 1;
        const { left, inner: [right] } = { left: ++calls, inner: [++calls] };
      }
      const value = work(4) + unpack();
      try { fail(); } catch (error) { return value * 10 + calls + error; }
      return -1;
    `;
    const result = await compile(body, target);
    if (!result.ok) throw new Error(result.error);
    const instance = new WebAssembly.Instance(new WebAssembly.Module(new Uint8Array(result.binary)));
    expect((instance.exports.run as () => number)()).toBe(runInNewContext(`(function () { ${body} })()`));
  },
  60_000,
);

it.each([
  ["a direct read", "return x; let x;"],
  ["an earlier write", "x = 2; return 3; let x;"],
  ["a captured read of an unpacked name", "return get(); const { x } = {}; function get() { return x; }"],
  ["a captured read", "return get(); let x; function get() { return x; }"],
  ["a shadowed name", "const x = 7; function inner() { return x; let x; } return inner();"],
  ["a direct eval", 'return eval("x"); let x;'],
  ["a parenthesized eval", 'return (eval)("x"); let x;'],
])(
  "retains the refusal for %s before the declaration",
  async (_what, body) => {
    const result = await compile(body);
    expect(result).toMatchObject({
      ok: false,
      stage: "abort-body",
      error: expect.stringContaining("got ReturnStatement"),
    });
  },
  60_000,
);
