// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe } from "vitest";
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

describe("#4259 top-level accessor claim gating", () => {
  itAnswersAsNode([
    [
      "partially claimable",
      `var sink;
class C {
  get x() { return 1; }
  set x(v) { sink = v; }
}
C.prototype["x"] = 2;
export function run() { return sink === 2 ? 1 : 0; }`,
      { run: [] },
    ],
    [
      "preparation withdrawal",
      `var sink;
class C {
  get x() { return "get"; }
  set x(v) { sink = v; }
}
C.prototype["x"] = "set";
export function run() { return sink === "set" ? 1 : 0; }`,
      { run: [] },
    ],
  ]);
});
