// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { moduleExceptionToHost } from "../src/runtime.js";
import { compiledExports, itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4167 async rejection payload identity", () => {
  it.each([
    ["plain object", () => ({ marker: 4167 })],
    ["primitive", () => "primitive-4167"],
  ])(
    "gives JavaScript the %s that a reaction threw",
    async (_label, makeReason) => {
      const exports = await compiledExports(`
      export function rejectFromReaction(reason: any): Promise<any> {
        return Promise.resolve(0).then(function() { throw reason; });
      }
      export function rejectFromGetter(reason: any): Promise<any> {
        const thenable: any = {};
        Object.defineProperty(thenable, "then", { get: function() { throw reason; } });
        return Promise.resolve(thenable);
      }
    `);
      const reason = makeReason();
      await expect(exports.rejectFromReaction!(reason)).rejects.toEqual(reason);
      await expect(exports.rejectFromGetter!(reason)).rejects.toEqual(reason);
    },
    120_000,
  );

  itAnswersAsNode([
    [
      "a reaction catches the very object that was thrown",
      `const reason: any = { marker: 4167 };
export function caught(): Promise<boolean> {
  return Promise.resolve(0).then(function () { throw reason; }).catch(function (caught) { return caught === reason; });
}
export async function fromGetter(): Promise<boolean> {
  const thenable: any = {};
  Object.defineProperty(thenable, "then", { get: function () { throw reason; } });
  try { await Promise.resolve(thenable); } catch (e) { return e === reason; }
  return false;
}`,
      { caught: [], fromGetter: [] },
    ],
  ]);

  it("normalizes only the exception carrying the installed module tag", () => {
    const tag = new WebAssembly.Tag({ parameters: ["externref"] });
    const payload = new Error("identity");
    const own = new WebAssembly.Exception(tag, [payload]);
    const foreignTag = new WebAssembly.Tag({ parameters: ["externref"] });
    const foreign = new WebAssembly.Exception(foreignTag, [payload]);
    const trap = new WebAssembly.RuntimeError("trap");
    const exports = { __exn_tag: tag };

    expect(moduleExceptionToHost(own, exports)).toBe(payload);
    expect(moduleExceptionToHost(foreign, exports)).toBe(foreign);
    expect(moduleExceptionToHost(trap, exports)).toBe(trap);
  });
});
