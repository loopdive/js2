// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { runnerOptions, runPrepared } from "./helpers/prepared-node-agreement.js";

// A cast tells object types apart by their structure alone. With an immutable slot the bag of a function's source text
// is the bag of a derived constructor, whose slot is its prototype: the text of `f` then becomes the prototype of `f`.
it("tells a function that keeps its text from a derived constructor", async () => {
  const source = `
class A {} class B extends A {}
var f = function (a) { return a; };
if (String(f) !== "function (a) { return a; }") throw 1;
if (Object.getPrototypeOf(f) !== Function.prototype) throw 2;
if (typeof f.call !== "function") throw 3;
if (Object.getPrototypeOf(B) !== A) throw 4;`;
  expect(() => new Function(source)()).not.toThrow();
  expect(await runPrepared(source, runnerOptions())).toBe("returned");
}, 60_000);
