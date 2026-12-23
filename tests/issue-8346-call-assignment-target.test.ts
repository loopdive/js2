// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8346 — Annex B "Runtime Errors for Function Call Assignment Targets": in sloppy code `f() = v`, `f() op= v`,
// `f()++`, `++f()` and a for-in or for-of head `f()` evaluate the call, then throw a ReferenceError, before the
// right-hand side or GetValue. Every case runs under Node first.
import { constants, runInNewContext } from "node:vm";
import { expect, it } from "vitest";
import { webCompatCallTarget } from "../src/ir/bindings/call-assignment-target.js";
import { requiredPreparedAbortBodies, requiredPreparedFrontendFailure } from "../src/test262/test262-prepared-entry.js";
import { ts } from "../src/ts-api.js";
import { compileAfterRpc } from "./helpers/prepared-compile-after-rpc.js";
import { preparedScriptOptions, runPreparedScript, TEST262_SCRIPT } from "./helpers/prepared-script-run.js";

const PRELUDE = [
  "var fCalled = false, fValueOfCalled = false, gCalled = false;",
  "function f() { fCalled = true; return { valueOf: function () { fValueOfCalled = true; return 1; } }; }",
  "function g() { gCalled = true; return 1; }",
].join("\n");

/** `statement` must throw a ReferenceError after calling `f`, and reach neither `valueOf` nor `g`. */
const throwsAfterTheCall = (statement: string, check = "if (!(caught instanceof ReferenceError)) throw 1;") =>
  `${PRELUDE}\nvar caught; try { ${statement} } catch (e) { caught = e; }\n${check}\nif (!fCalled || fValueOfCalled || gCalled) throw 2;`;

/** The message Node gives the error `statement` throws (the texts V8 uses per position). */
const nodeMessage = (statement: string): string =>
  runInNewContext(
    `${PRELUDE}\nvar caught; try { ${statement} } catch (e) { caught = e; }\ncaught.message`,
    constants.DONT_CONTEXTIFY,
  );

it.each([
  "f() = g();",
  "(f()) = g();",
  "f() += g();",
  "f()++;",
  "++f();",
  "for (f() in [1]) {}",
  "for (f() of [1]) {}",
  "var v = (f() = g());",
  "var v = (f() += g());",
  "var v = f()++;",
  "var v = ++f();",
  "(function () { f() = g(); })();",
  "(function () { f()--; })();",
  "(function () { for (f() in [1]) {} })();",
  "(function () { for (f() of [1]) {} })();",
])(
  "evaluates the call target, then throws a ReferenceError with Node's message: %s",
  async (statement) => {
    const message = JSON.stringify(nodeMessage(statement));
    const source = throwsAfterTheCall(
      statement,
      `if (!(caught instanceof ReferenceError) || caught.message !== ${message}) throw 1;`,
    );
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
  },
  120000,
);

it("evaluates a loop head per step, so an empty iteration neither calls nor throws", async () => {
  const source = `${PRELUDE}\nfor (f() in {}) {}\nfor (f() of []) {}\nif (fCalled) throw 1;`;
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
}, 120000);

it("keeps a function named `async` an ordinary call target", async () => {
  const source =
    "function async() {} var caught; try { async() = 1; } catch (e) { caught = e; }\n" +
    "if (!(caught instanceof ReferenceError)) throw 1;";
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).not.toThrow();
  expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("returned");
}, 120000);

it.each([
  throwsAfterTheCall("f() = g();", "if (caught instanceof ReferenceError) throw 1;"),
  throwsAfterTheCall("for (f() in [1]) {}", "if (caught instanceof ReferenceError) throw 1;"),
])(
  "does not satisfy an inverted assertion: %s",
  async (source) => {
    expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).toThrow();
    expect(await runPreparedScript(source, "test.js", TEST262_SCRIPT)).toBe("threw");
  },
  120000,
);

// V8 throws its ReferenceError at run time for the two SyntaxError shapes below; Node only confirms they do not run.
it("keeps the early error of a call target in strict code", async () => {
  const source = `${PRELUDE}\n(function () { "use strict"; f() = 1; })();`;
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).toThrow();
  const result = await compileAfterRpc(source, preparedScriptOptions("test.js", TEST262_SCRIPT));
  const failure = requiredPreparedFrontendFailure(result);
  expect(failure?.phase).toBe("early");
  expect(failure?.diagnostics.map((diagnostic) => diagnostic.message)).toEqual([
    "Invalid left-hand side in assignment",
  ]);
}, 120000);

it("keeps refusing a call inside a destructuring target", async () => {
  const source = `${PRELUDE}\n(function () { [f()] = [1]; })();`;
  expect(() => runInNewContext(source, constants.DONT_CONTEXTIFY)).toThrow();
  const result = await compileAfterRpc(source, preparedScriptOptions("test.js", TEST262_SCRIPT));
  expect(
    requiredPreparedAbortBodies(result)
      ?.map((row) => row.detail)
      .join("\n"),
  ).toContain("destructuring assignment target CallExpression");
}, 120000);

/** The left-hand side of the assignment statement `statement`, as the IR sees it. */
const assignmentTarget = (statement: string): ts.Expression => {
  const file = ts.createSourceFile("t.js", statement, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  return ((file.statements[0] as ts.ExpressionStatement).expression as ts.BinaryExpression).left;
};
const preparedLane = { createsFunctionObjects: () => true };

it.each([
  ["f() = 1", true],
  ["(f()) = 1", true],
  ["f?.() = 1", false],
  ["a?.b() = 1", false],
  ["(a?.b)() = 1", true],
  ["super() = 1", false],
  ["import('m') = 1", false],
  ["o.p = 1", false],
])("web-compat is the plain CallExpression production only: %s", (statement, webCompat) => {
  const target = assignmentTarget(statement);
  expect(webCompatCallTarget(target, { resolver: preparedLane, functionCodeStrict: false }) !== null).toBe(webCompat);
});

it("web-compat needs code the lane knows to be non-strict, on the Prepared lane", () => {
  const target = assignmentTarget("f() = 1");
  expect(webCompatCallTarget(target, { resolver: preparedLane, functionCodeStrict: true })).toBeNull();
  expect(webCompatCallTarget(target, { resolver: preparedLane })).toBeNull();
  expect(webCompatCallTarget(target, { functionCodeStrict: false })).toBeNull();
});
