// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #7106 S3c — test262's `Test262Error`, a constructor function that calls
// itself with `new` when it was called without.
import { describe, expect, it } from "vitest";
import { bothAnswers, printedLines } from "./helpers/both-answers.js";

const HARNESS = `
function Test262Error(message) {
  if (!(this instanceof Test262Error)) return new Test262Error(message);
  this.message = message || "";
}
Test262Error.prototype.toString = function () { return "Test262Error: " + this.message; };
function thrower(m) { throw new Test262Error(m); }
var seven = 7;
`;

const PROBE = `
function ok() {
  var n = 0;
  var e = new Test262Error("x");
  var f = Test262Error("y");
  if (e instanceof Test262Error) n += 1;
  if (f instanceof Test262Error) n += 2;
  if (String(e) === "Test262Error: x") n += 4;
  if (e.message === "x") n += 8;
  if (e.constructor === Test262Error) n += 16;
  try { thrower("t"); } catch (x) { if (x instanceof Test262Error && x.message === "t") n += 32; }
  if (new Test262Error(seven).message === 7) n += 64;
  if (new Test262Error().message === "") n += 128;
  if (!({} instanceof Test262Error)) n += 256;
  return n;
}
`;

const GUARDED = `
function Guarded(message) {
  if (!(this instanceof Guarded)) return new Guarded(message);
  this.message = message || "";
}
var seven = 7;
Object.defineProperty(Guarded.prototype, "message", { value: "frozen", writable: false });
function ok() {
  try {
    new Guarded(seven);
    return new Guarded("x").message === "frozen" ? 1 : 2;
  } catch (e) {
    return e instanceof TypeError ? 3 : 4;
  }
}`;

const inScript = (program: string) => printedLines(`${program}\nconsole.log(ok());`);

describe("#7106 S3c — a constructor function that guards itself", () => {
  it("constructs, guards and stores in a sloppy and in a strict script", async () => {
    expect(await inScript(HARNESS + PROBE)).toEqual(["511"]);
    expect(await inScript(`"use strict";${HARNESS}${PROBE}`)).toEqual(["511"]);
  });

  it("a sloppy store keeps going past a failed [[Set]]; a strict one throws", async () => {
    expect(await inScript(GUARDED)).toEqual(["1"]);
    expect(await inScript(`"use strict";${GUARDED}`)).toEqual(["3"]);
  });

  it("answers the same beside code that is only known at run time", async () => {
    const evaluate =
      'function g(s) { return new Function("return " + s)(); }\nconsole.log(g("Test262Error") === Test262Error);';
    expect(await inScript(HARNESS + PROBE + evaluate)).toEqual(["true", "511"]);
  });

  it("a constructor function without a guard", async () => {
    const source = `function Point(x) { this.x = x; }
      export function ok() { var p = new Point(3); return p.x === 3 && p instanceof Point ? 1 : 0; }`;
    const { js2, node } = await bothAnswers(source, "ok", [], { fileName: "test.js", skipSemanticDiagnostics: true });
    expect(js2).toBe(1);
    expect(node).toBe(1);
  });
});
