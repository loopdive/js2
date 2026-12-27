// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #4438: `new` on a function made from a text at run time, and on an ordinary one. */
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4438 construct through a function made at run time", () => {
  itAnswersAsNode([
    [
      "`new` runs the body with a fresh object",
      `var F = Function("this.p = 1;");
       export function probe() { return new F().p; }`,
      { probe: [] },
    ],
    [
      "`prototype` and `constructor` are there from the start",
      `var F = Function("this.p = 1;");
       export function probe() { return F.prototype.constructor === F && new F() instanceof F; }`,
      { probe: [] },
    ],
    [
      "a declared constructor beside it",
      `function G() { this.p = 1; }
       export function probe() { return new G().p; }`,
      { probe: [] },
    ],
  ]);
});
