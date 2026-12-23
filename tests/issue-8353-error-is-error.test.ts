// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #8353 — `Error.isError` (§20.5.2.1) on the Prepared path: the realm's [[ErrorData]] brand of its argument. The
// expected answers are written out from the specification, since the node this suite runs on has no `Error.isError`.
import { afterEach, expect, it, vi } from "vitest";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const SLOW = 900_000;

/** `body`'s `out` is `expected`, and a program asserting another `out` throws. */
async function answers(body: string, expected: string): Promise<void> {
  const asserting = (answer: string) => `${body}\nif (out !== ${JSON.stringify(answer)}) throw 1;`;
  expect(await runPrepared(asserting(expected), runnerOptions())).toBe("returned");
  expect(await runPrepared(asserting(`${expected}!`), runnerOptions())).toBe("threw");
}

it(
  "answers by the [[ErrorData]] slot: every realm error, a caught one, no primitive, constructor or look-alike",
  async () =>
    answers(
      `var caught; try { null.x; } catch (e) { caught = e; }
var fake = Object.create(Error.prototype); fake.message = ""; fake.constructor = Error;
var out = "" + Error.isError(new Error("m")) + Error.isError(new TypeError()) + Error.isError(new RangeError()) + Error.isError(new AggregateError([]))
  + Error.isError(caught) + Error.isError(Error("called"))
  + "|" + Error.isError() + Error.isError(undefined) + Error.isError(null) + Error.isError(1) + Error.isError("Error") + Error.isError(true)
  + "|" + Error.isError({}) + Error.isError([]) + Error.isError(function () {}) + Error.isError(Error) + Error.isError(TypeError) + Error.isError(Error.prototype) + Error.isError(fake);
var detached = Error.isError; out += "|" + detached(new Error()) + detached.call(1, {}) + Error.isError.call(undefined, new SyntaxError());`,
      "truetruetruetruetruetrue|falsefalsefalsefalsefalsefalse|falsefalsefalsefalsefalsefalsefalse|truefalsetrue",
    ),
  SLOW,
);

it(
  "is a function object of length 1 named isError, not a constructor, on a writable and configurable property",
  async () =>
    answers(
      `function t(f) { try { f(); return "ok"; } catch (e) { return e.constructor.name; } }
var d = Object.getOwnPropertyDescriptor(Error, "isError");
var out = typeof Error.isError + Error.isError.length + Error.isError.name + d.writable + d.enumerable + d.configurable + (d.value === Error.isError)
  + Object.prototype.hasOwnProperty.call(Error, "isError") + Object.prototype.hasOwnProperty.call(TypeError, "isError") + (TypeError.isError === Error.isError)
  + t(function () { new Error.isError(); }) + (Object.getOwnPropertyNames(Error).indexOf("isError") >= 0) + (Object.keys(Error).length === 0);`,
      "function1isErrortruefalsetruetruetruefalsetrueTypeErrortruetrue",
    ),
  SLOW,
);
