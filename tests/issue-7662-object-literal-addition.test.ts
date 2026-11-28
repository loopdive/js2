// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

it("evaluates both operands before converting an ordinary object for addition", async () => {
  await agreesWithNode(
    `var state = { log: "" };
     function rhs() { state.log = state.log + "r"; return "s"; }
     var answer = ({valueOf: function(){ state.log = state.log + "v"; return 4; }}) + rhs();
     var out = answer + state.log;`,
    true,
    runnerOptions(),
  );
});

it("skips left object conversion when the right operand throws", async () => {
  await agreesWithNode(
    `var state = { log: "" };
     function rhs() { state.log = state.log + "r"; throw 8; }
     try { ({valueOf: function(){ state.log = state.log + "v"; return 4; }}) + rhs(); }
     catch(e) { state.log = state.log + e; }
     var out = state.log;`,
    true,
    runnerOptions(),
  );
});
