// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * #4394 — §9.1.1.4.18 CreateGlobalFunctionBinding: the top-level functions of a script are properties of the global
 * object. `asyncHelpers.js` of test262 asks `Object.prototype.hasOwnProperty.call(globalThis, "$DONE")` for one. Those
 * of a module are not.
 */
import { describe, expect, it } from "vitest";
import { allAnswers, printedLines } from "./helpers/both-answers.js";

describe("#4394 — top-level functions and the global object", () => {
  it("a script's are its properties", async () => {
    const program = `
      function $DONE(err) { return err; }
      function helper() { return 7; }
      const has = (name) => Object.prototype.hasOwnProperty.call(globalThis, name);
      console.log([has("$DONE"), has("helper"), has("absent"), globalThis.helper === helper].join());
    `;
    expect(await printedLines(program)).toEqual(["true,true,false,true"]);
  });

  it("a module's are not", async () => {
    const { js2, node } = await allAnswers(`
      export function helper(): number { return 7; }
      export function has(): boolean { return Object.prototype.hasOwnProperty.call(globalThis, "helper"); }
    `);
    expect(js2).toEqual(node);
  });
});
