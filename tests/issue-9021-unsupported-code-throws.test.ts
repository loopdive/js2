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
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { owningRefusals } from "../src/ir/control-flow/abort-bodies.js";
import { UNSUPPORTED_PREFIX, UnsupportedThrows } from "../src/ir/control-flow/unsupported-throws.js";
import { makeUnitSynthetic } from "../src/ir/modules/module-init.js";
import { demoteToLegacy } from "../src/shared/contracts/ir-preparation-errors.js";
import { ts } from "../src/ts-api.js";
import { captureNativeStdout } from "../scripts/test262-native-drain.mjs";
import { isWasmTrap } from "../scripts/lib/wasm-exn-render.mjs";
import { runnerOptions, yieldToRpc } from "./helpers/prepared-node-agreement.js";

const SLOW = 180_000;
/** A literal without a provider: its repetition is past what the RegExp engine unrolls. */
const REFUSED = "/a{10001}/";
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
  // `code` ends before the constant is made, in a way that only the lowering sees.
  it.each([
    ["a refused statement", `const r = ${REFUSED}; const g = (x) => (k ? x : 1);`],
    [
      "a refused one in a case",
      `switch (k) { case 1: out.f = (x) => g(x) + 1; const r = ${REFUSED}; const g = (x) => (k ? x : 1); }`,
    ],
    ["a folded return", 'if ("a" !== "b") return 1; const g = (x) => (k ? x : 1);'],
    ["a break", "for (;;) { out.f = (x) => g(x) + 1; break; const g = (x) => (k ? x : 1); }"],
  ])(
    "(#11112) a function that calls a constant one behind %s meets an uninitialized name",
    async (_, code) => {
      const first = code.includes("out.f") ? "" : "function f(x) { return g(x) + 1; } out.f = f;";
      const { printed } = await run(`const out = {};
function outer(k) { ${first} ${code} }
try { outer(1); } catch (e) { console.log(e.name); }
try { out.f(1); } catch (e) { console.log(e.name); }`);
      expect(printed.at(-1)).toBe("ReferenceError");
      expect(printed).toHaveLength(code.includes(REFUSED) ? 2 : 1);
    },
    SLOW,
  );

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
    "an operation that only some values reach",
    async () => {
      const reason = "RegExp pattern outside the run-time compiler";
      const { printed, report } = await run(`var f = function (v) { return new RegExp(v + "{10001}"); };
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

  it("(#10860) a refusal raised at a function the lowering makes anew is the unit's, not each of theirs", () => {
    const source = ts.createSourceFile("test.js", "class A {}", ts.ScriptTarget.Latest, true);
    let tries = 0;
    const lower = () => {
      if (++tries > 3) throw new Error("no end");
      owningRefusals(makeUnitSynthetic("made", []), () => demoteToLegacy("body-shape-rejected", "always"));
    };
    const refused = new UnsupportedThrows();
    expect(() => refused.lower(new AllocSiteRegistry(), source.statements[0], lower)).toThrow(/always/);
    expect(refused.unsupported()).toMatchObject([{ kind: "code", line: 1, column: 1, reason: "always" }]);
  });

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
