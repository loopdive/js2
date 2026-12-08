// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { runInNewContext } from "node:vm";
import { afterEach, expect, it, vi } from "vitest";
import { abortsAtRunTime, refusal, runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

const options = () => ({
  ...runnerOptions(),
  fileName: "test.mjs",
  scriptGoal: false,
  inferModuleStrictArguments: true,
});

it("uses the native Symbol.iterator key through own and inherited properties", async () => {
  const source = `export {};
    (function () {
      var prototype = { "@@iterator": 19 };
      if (typeof Symbol !== "undefined") {
        prototype[Symbol.iterator] = function () { return 7; };
      }
      var derived = Object.create(prototype);
      var own = prototype[Symbol.iterator];
      var inherited = derived[Symbol.iterator];
      if (own() !== 7 || inherited !== own || derived["@@iterator"] !== 19) throw 1;
      if (Object.keys(prototype).length !== 1) throw 4;
      var array = [4];
      array[Symbol.iterator] = inherited;
      var arrayIterator = array[Symbol.iterator];
      if (arrayIterator() !== 7 || array[0] !== 4) throw 2;
      var plainFunction = function () {};
      var absent = plainFunction[Symbol.iterator];
      if (typeof absent !== "undefined") throw 3;
    })();`;
  await expect(runPrepared(source, options())).resolves.toBe("returned");
}, 240_000);

it("keeps the value of a shadowing Symbol binding", async () => {
  const source = `export {};
    (function (Symbol) {
      if (typeof Symbol !== "object" || Symbol.iterator !== "own") throw 1;
    })({ iterator: "own" });`;
  await expect(runPrepared(source, options())).resolves.toBe("returned");
}, 240_000);

it("keeps the existing refusal when the module can replace the global Symbol binding", async () => {
  const source = `export {};
    if (typeof Symbol !== "function") throw 1;
    globalThis.Symbol = undefined;`;
  expect(await refusal(source, options())).toContain('identifier "Symbol" is not in scope');
});

const nodeModuleBody = (source: string): unknown => runInNewContext(source.replace("export {};", '"use strict";'));

it.each([
  ["var array = []; if (typeof array[Symbol.iterator] !== 'function') throw 1;", "%Array.prototype%"],
  [
    "Object.prototype[Symbol.iterator] = 23; if (typeof [][Symbol.iterator] !== 'function') throw 1;",
    "%Array.prototype%",
  ],
])(
  "stops at an unmaterialized builtin iterator for %s",
  async (body, prototype) => {
    await abortsAtRunTime(
      `export {}; ${body}`,
      options(),
      `the realm does not hold ${prototype}[Symbol.iterator]`,
      nodeModuleBody,
    );
  },
  240_000,
);

it("uses the native iterator key in nullish receiver TypeErrors", async () => {
  const source = `export {};
    function check(x, readMessage, writeMessage) {
      try { x[Symbol.iterator]; throw 1; } catch (e) { if (e.message !== readMessage) throw 2; }
      try { x[Symbol.iterator] = 2; throw 1; } catch (e) { if (e.message !== writeMessage) throw 3; }
    }
    check(null, "object null is not iterable (cannot read property Symbol(Symbol.iterator))",
      "Cannot set properties of null (setting 'Symbol(Symbol.iterator)')");
    check(undefined, "undefined is not iterable (cannot read property Symbol(Symbol.iterator))",
      "Cannot set properties of undefined (setting 'Symbol(Symbol.iterator)')");`;
  expect(() => nodeModuleBody(source)).not.toThrow();
  expect(await runPrepared(source, options())).toBe("returned");
}, 240_000);

it("uses the nearest iterator descriptor above a receiver and below an unheld builtin", async () => {
  const source = `export {}; (function () {
    var array = [];
    var original = function () { return this.value; };
    array[Symbol.iterator] = original;
    var child = Object.create(array);
    child.value = 42;
    if (child[Symbol.iterator] !== original) throw 1;
    child[Symbol.iterator] = 17;
    if (child[Symbol.iterator] !== 17 || array[Symbol.iterator] !== original) throw 2;
    var string = new String("");
    string[Symbol.iterator] = 23;
    var fromString = Object.create(string);
    if (fromString[Symbol.iterator] !== 23) throw 3;
  })();`;
  expect(() => nodeModuleBody(source)).not.toThrow();
  expect(await runPrepared(source, options())).toBe("returned");
}, 240_000);

it("identifies an unmodelled builtin reached through a dynamic receiver", async () => {
  const source = `export {}; var constructor = Object;
    if (typeof constructor[Symbol.iterator] !== "undefined") throw 1;`;
  await abortsAtRunTime(
    source,
    options(),
    "a Symbol.iterator key reaches an unmodelled builtin object",
    nodeModuleBody,
  );
}, 240_000);
