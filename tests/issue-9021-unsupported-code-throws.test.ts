// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9021 — `unsupportedCode: "throw"`: code the Prepared path cannot compile throws an Error with the reason and its
// place when it is reached, and the compile lists it. Without the option nothing changes: the refused function is the
// abort body (#7354 U), and a refused top level fails the compile.
import { describe, expect, it } from "vitest";
import {
  compile,
  requiredPreparedAbortBodies,
  requiredPreparedUnsupportedCode,
} from "../src/test262/test262-prepared-entry.js";
import { instantiatePreparedArtifact } from "../src/test262/test262-prepared-runtime.js";
import { UNSUPPORTED_PREFIX } from "../src/ir/control-flow/unsupported-throws.js";
import { captureNativeStdout } from "../scripts/test262-native-drain.mjs";
import { isWasmTrap } from "../scripts/lib/wasm-exn-render.mjs";
import { runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
/** A literal without a provider: its repetition is past what the RegExp engine unrolls. */
const REFUSED = "/a{1001}/";
const REASON = "RegExp literal has no provider";

async function compileThrowing(source: string) {
  await yieldToRpc();
  return compile(source, { ...runnerOptions(), unsupportedCode: "throw" });
}

/** What `source` prints, whether its top level ended with an exception, and the report. */
async function run(source: string) {
  const result = await compileThrowing(source);
  expect(result.errors.filter((error) => error.severity !== "warning")).toEqual([]);
  expect(WebAssembly.validate(result.binary)).toBe(true);
  const { exports } = instantiatePreparedArtifact(result).instance;
  let thrown: unknown;
  try {
    (exports.__module_init as () => void)();
    (exports.__drain_microtasks as (() => void) | undefined)?.();
  } catch (error) {
    thrown = error;
  }
  const printed: string[] = [];
  captureNativeStdout(exports, (line: string) => printed.push(line));
  const report = requiredPreparedUnsupportedCode(result)!;
  return { printed, thrown, report, code: report.filter(({ kind }) => kind === "code") };
}

const refusedAt = (line: number, column: number): string =>
  `${UNSUPPORTED_PREFIX}${REASON} (test.js:${line}:${column})`;

describe("#9021 — unsupported code throws when it is reached", () => {
  it(
    "a refused statement: the function's other paths run, and the report names it",
    async () => {
      const { printed, thrown, code } = await run(`function g(c) {
  if (c) return ${REFUSED};
  return "fine";
}
console.log(g(false));
try { g(true); } catch (e) { console.log(e instanceof Error, e.name, e.message); }`);
      expect(thrown).toBeUndefined();
      expect(printed).toEqual(["fine", `true Error ${refusedAt(2, 10)}`]);
      expect(code).toEqual([{ kind: "code", file: "test.js", line: 2, column: 10, function: "g", reason: REASON }]);
    },
    SLOW,
  );

  it(
    "the top level: what comes before it runs, an uncaught one ends the program as a throw and not as a trap",
    async () => {
      const { printed, thrown } = await run(`console.log("before");
var r = ${REFUSED};
console.log("after", typeof r);`);
      expect(printed).toEqual(["before"]);
      expect(thrown).toBeInstanceOf(WebAssembly.Exception);
      expect(isWasmTrap(thrown)).toBe(false);
    },
    SLOW,
  );

  it.each([
    ["an arrow's expression", `var f = () => ${REFUSED}; try { f(); } catch (e) { console.log(e.message); }`],
    ["a method", `class A { m() { return ${REFUSED}; } } try { new A().m(); } catch (e) { console.log(e.message); }`],
    [
      "a constructor",
      `class A { constructor() { this.r = ${REFUSED}; } } try { new A(); } catch (e) { console.log(e.message); }`,
    ],
    [
      "an async function answers a rejected promise",
      `async function f() { await 1; return ${REFUSED}; } f().catch((e) => console.log(e.message));`,
    ],
    [
      "a concise async arrow answers a rejected promise",
      `var f = async () => ${REFUSED}; f().catch((e) => console.log(e.message));`,
    ],
    ["a field", `class A { a = 1; r = ${REFUSED}; } try { new A(); } catch (e) { console.log(e.message); }`],
    [
      "a generator throws from next",
      `function* g() { yield 1; yield ${REFUSED}; } var i = g(); i.next();
try { i.next(); } catch (e) { console.log(e.message); }`,
    ],
    [
      "a default parameter",
      `function f(a = ${REFUSED}) { return a; } try { f(); } catch (e) { console.log(e.message); }`,
    ],
  ])(
    "%s",
    async (_name, source) => {
      const { printed, code } = await run(source);
      expect(code).toHaveLength(1);
      expect(printed).toHaveLength(1);
      expect(printed[0]).toMatch(new RegExp(`^${UNSUPPORTED_PREFIX}${REASON} \\(test\\.js:1:\\d+\\)$`));
    },
    SLOW,
  );

  it(
    "around it: finally runs, a loop goes on, a planned string append is no drift",
    async () => {
      const { printed } = await run(`function f() { try { return ${REFUSED}; } finally { console.log("finally"); } }
try { f(); } catch (e) { console.log("caught"); }
for (const x of [1, 2]) { try { const y = ${REFUSED}; console.log(y); } catch (e) { console.log(x); } }
function g() { var s = ""; for (var i = 0; i < 3; i++) { s += "x"; if (i === 1) s += ${REFUSED}; } return s; }
try { g(); } catch (e) { console.log("append"); }`);
      expect(printed).toEqual(["finally", "caught", "1", "2", "append"]);
    },
    SLOW,
  );

  it(
    "a function whose parameter is refused throws when called; the statements after its declaration run",
    async () => {
      const { printed } = await run(`{ function h(a = ${REFUSED}) {} console.log("block"); }
switch (1) { case 1: function n(a = ${REFUSED}) {} console.log("clause"); }
try { n(); } catch (e) { console.log(e instanceof Error); }`);
      expect(printed).toEqual(["block", "clause", "true"]);
    },
    SLOW,
  );

  it(
    "(#8402) a gap of the physical plan is the function's: an async one rejects",
    async () => {
      const { printed, code } = await run(`async function f(x) { await 1; return Math.cosh(x); }
f(1).catch((e) => console.log(e.message)); console.log("sync");`);
      expect(printed).toEqual([
        "sync",
        expect.stringMatching(/^Not supported by js2: .*math\.cosh.* \(test\.js:1:1\)$/),
      ]);
      expect(code).toEqual([expect.objectContaining({ line: 1, column: 1, function: "f" })]);
    },
    SLOW,
  );

  it(
    "an operation that only some values reach",
    async () => {
      const reason = "member read 'normalize' of a string needs String.prototype's properties";
      const { printed, report } = await run(`var f = function (v) { return v.normalize(); };
try { f("a"); } catch (e) { console.log(e instanceof Error, e.message); }`);
      expect(printed).toEqual([`true ${UNSUPPORTED_PREFIX}${reason} (test.js:1:9)`]);
      expect(report).toContainEqual(expect.objectContaining({ kind: "operation", line: 1, column: 9, reason }));
    },
    SLOW,
  );

  it("a supported program has no refused code", async () => {
    const { printed, code } = await run(`console.log(1 + 1);`);
    expect(printed).toEqual(["2"]);
    expect(code).toEqual([]);
  });

  it.each([["function g( { "], ["let a; let a;"], ['"use strict"; with ({}) {}']])(
    "an error JavaScript reports early still fails the compile: %s",
    async (source) => {
      const result = await compileThrowing(source);
      expect(result.success).toBe(false);
    },
  );

  it(
    "without the option the function is an abort body, and there is no such report",
    async () => {
      await yieldToRpc();
      const result = await compile(`function g() { return ${REFUSED}; } g();`, runnerOptions());
      expect(result.success).toBe(true);
      expect(requiredPreparedAbortBodies(result)).toHaveLength(1);
      expect(requiredPreparedUnsupportedCode(result)).toBeUndefined();
      const run = () => (instantiatePreparedArtifact(result).instance.exports.__module_init as () => void)();
      expect(run).toThrow(WebAssembly.RuntimeError);
    },
    SLOW,
  );
});
