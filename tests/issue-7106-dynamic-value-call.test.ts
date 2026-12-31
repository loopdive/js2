// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#7106, stage 4) `assert.throws` of test262: a call of a function in a parameter, and what the caught value is.
import { describe, expect, it } from "vitest";
import { compile, type CompileResult } from "../src/index.js";

const OPTIONS = { target: "standalone", skipSemanticDiagnostics: true, deferTopLevelInit: true } as const;

async function initializeAndRun(result: CompileResult): Promise<number> {
  expect(result.success, result.errors.map((error) => error.message).join("\n")).toBe(true);
  const { instance } = await WebAssembly.instantiate(result.binary, {});
  (instance.exports.__module_init as () => void)();
  return (instance.exports.run as () => number)();
}

function node(source: string): number {
  return new Function(`"use strict";\n${source.replace(/\bexport /g, "")}\nreturn run();`)() as number;
}

const DYNAMIC_CALL = `/** @returns {number} */ function subject() { return 0; }
subject.run = function (func, message) {
  try {
    func();
  } catch (thrown) {
    return;
  }
  throw message;
};
export function run() {
  var n = 0;
  var called = 0;
  try { subject.run(function () { called += 1; throw 1; }, "no"); n += 1; } catch (e) { n += 10; }
  try { subject.run(function () { called += 100; }, "no"); n += 1000; } catch (e) { if (e === "no") n += 10000; }
  try { subject.run(5, "no"); n += 100000; } catch (e) { n += 1000000; }
  try { subject.run(function () { if (this !== undefined) called += 10000; throw 2; }, "no"); } catch (e) { n += 5; }
  return n + called * 10000000;
}`;

const THROWS = `/** @returns {number} */ function subject() { return 0; }
subject.throws = function (expectedErrorConstructor, func, message) {
  var expectedName, actualName;
  if (typeof func !== "function") {
    throw 'assert.throws requires two arguments: the error constructor ' +
      'and a function to run';
    return;
  }
  if (message === undefined) {
    message = '';
  } else {
    message += ' ';
  }

  try {
    func();
  } catch (thrown) {
    if (typeof thrown !== 'object' || thrown === null) {
      message += 'Thrown value was not an object!';
      throw message;
    } else if (thrown.constructor !== expectedErrorConstructor) {
      expectedName = expectedErrorConstructor.name;
      actualName = thrown.constructor.name;
      if (expectedName === actualName) {
        message += 'Expected a ' + expectedName + ' but got a different error constructor with the same name';
      } else {
        message += 'Expected a ' + expectedName + ' but got a ' + actualName;
      }
      throw message;
    }
    return;
  }

  message += 'Expected a ' + expectedErrorConstructor.name + ' to be thrown but no exception was thrown at all';
  throw message;
};
export function run() {
  var n = 0;
  try { subject.throws(TypeError, function () { null.x; }); n += 1; } catch (e) { n += 10; }
  try { subject.throws(TypeError, function () {}); n += 100; } catch (e) { if (e === "Expected a TypeError to be thrown but no exception was thrown at all") n += 1000; }
  try { subject.throws(RangeError, function () { null.x; }, "m"); n += 10000; } catch (e) { if (e === "m Expected a RangeError but got a TypeError") n += 100000; }
  try { subject.throws(TypeError, function () { throw 1; }); } catch (e) { if (e === "Thrown value was not an object!") n += 1000000; }
  return n;
}`;

describe("#7106 Stage 4 — calls through a dynamic value", () => {
  it("calls, refuses a non-callable with TypeError, and leaves `this` undefined in the callee", async () => {
    const result = await compile(DYNAMIC_CALL, OPTIONS);
    expect(node(DYNAMIC_CALL)).toBe(1010110001);
    expect(await initializeAndRun(result)).toBe(1010110001);
  }, 35_000);

  it("prepares an assert.throws-shaped initializer (dynamic catch binding) and agrees with node", async () => {
    const result = await compile(THROWS, OPTIONS);
    expect(node(THROWS)).toBe(1101001);
    expect(await initializeAndRun(result)).toBe(1101001);
  }, 35_000);

  it("refuses the removed option of the older compiler", async () => {
    // The removed spelling at the public JavaScript argument boundary.
    await expect(
      Reflect.apply(compile, undefined, [
        DYNAMIC_CALL,
        {
          ...OPTIONS,
          target: "standalone",
          semanticProviders: "host-assisted",
        },
      ]),
    ).rejects.toThrow(
      'Compile option semanticProviders: "host-assisted" selected the host-assisted semantic profile, which #6979 removed',
    );
  }, 60_000);
});
