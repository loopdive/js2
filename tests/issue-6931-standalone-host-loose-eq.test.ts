// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// #6931: `==` and `!=` on any value that JavaScript passes to an `any` parameter.
import { describe, expect, it } from "vitest";
import { js2Exports, nodeExports } from "./helpers/both-answers.js";

const SOURCE = `
export function eqNumber(o: any): number { return o == 1 ? 1 : 0; }
export function eqString(o: any): number { return o == "1" ? 1 : 0; }
export function neNumber(o: any): number { return o != 1 ? 1 : 0; }
function same(o: any): number { return o == 1 ? 1 : 0; }
export function ofString(): number { return same("1"); }
export function ofBoolean(): number { return same(true); }
export function ofObject(): number { return same({ valueOf() { return 1; } }); }
export function ofUndefined(): number { return same(undefined); }
`;
const VALUES = [1, 5, null, 1.5, "1", "x", {}, undefined, true];

describe("#6931 loose equality on an `any` value", () => {
  it("answers as Node for each value from outside", async () => {
    const [js2, node] = [await js2Exports(SOURCE), nodeExports(SOURCE)];
    for (const name of ["eqNumber", "eqString", "neNumber"]) {
      for (const value of VALUES) {
        expect(js2[name]!(value), `${name}(${JSON.stringify(value)})`).toBe(node[name]!(value));
      }
    }
  });

  it.each(["ofString", "ofBoolean", "ofObject", "ofUndefined"])(
    "answers as Node for a value of its own: %s",
    async (name) => {
      expect((await js2Exports(SOURCE))[name]!()).toBe(nodeExports(SOURCE)[name]!());
    },
  );
});
