// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { runPrepared, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each(["eval", "(0, eval)"])(
  "shares the existing Script block function with %s",
  async (callee) => {
    const source = `
 { function f() { return 1; } }
 var old = f;
 ${callee}("if (false) { function f() { return 2; } }");
 if (f !== old) throw 1;
 ${callee}("{ function f() { return 3; } }");
 var d = Object.getOwnPropertyDescriptor(this, "f");
 if (old() !== 1 || f() !== 3 || d.value !== f || !d.enumerable || !d.writable || d.configurable) throw 2;
 `;
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  300000,
);

it.each([
  [
    "sloppy object target",
    `
 var g = this;
 if ("outcome" in g) throw 1;
 var rhs = { get key() { if ("outcome" in g) throw 2; return 42; } };
 var result = { key: outcome } = rhs;
 var d = Object.getOwnPropertyDescriptor(g, "outcome");
 if (result !== rhs || outcome !== 42 || !d.configurable || !d.enumerable || !d.writable || "key" in g) throw 3;
 function local(outcome) { ({key: outcome} = {key: 7}); return outcome; }
 if (local(0) !== 7 || outcome !== 42) throw 4;`,
  ],
  [
    "strict missing binding",
    `"use strict";
 var caught = false;
 try { ({ key: missing } = {key: 1}); } catch (e) { caught = e instanceof ReferenceError; }
 if (!caught || "missing" in this) throw 1;`,
  ],
  [
    "array and iteration targets",
    `
 [first] = [3];
 for ({key: last} of [{key: 5}, {key: 7}]) {}
 if (first !== 3 || this.last !== 7) throw 1;`,
  ],
])(
  "uses Script references for %s",
  async (_, source) => {
    expect(await runPrepared(source, runnerOptions())).toBe("returned");
  },
  300000,
);
