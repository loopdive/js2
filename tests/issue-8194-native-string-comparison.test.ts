// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, runnerOptions } from "./helpers/prepared-node-agreement.js";
import { buildObjectSameValueBody } from "../src/runtime/wasmgc/values/object-same-value-body.js";
import { walkInstructions } from "../src/wasm/model/instruction-walk.js";

afterEach(() => vi.restoreAllMocks());

it.each(["same-value", "number-equal"] as const)("forwards only to an AnyString comparator (%s)", (numberEquality) => {
  const calls = (stringInputs?: "any") => {
    const body = buildObjectSameValueBody({
      numberEquality,
      stringInputs,
      typeofNumIdx: 1,
      typeofBoolIdx: 2,
      unboxNumIdx: 3,
      unboxBoolIdx: 4,
      anyStrTypeIdx: 5,
      strFlattenIdx: 6,
      strEqualsIdx: 7,
    });
    const result: number[] = [];
    walkInstructions(body, (op) => {
      if (op.op === "call" && (op.funcIdx === 6 || op.funcIdx === 7)) result.push(op.funcIdx);
    });
    return result;
  };
  expect(calls()).toEqual([6, 6, 7]);
  expect(calls("any")).toEqual([7]);
});

it("compares computed and literal strings after single evaluation of both operands", async () => {
  await agreesWithNode(
    `
var out = "", order = "";
function left(v) { order += "l"; return v; }
function right(v) { order += "r"; return v; }
function check(a,b) { out += (left(a) === right(b)) + ":" + Object.is(a,b) + "|"; }
function join(a,b) { return a + b; }
check(join("a", "bc"), "abc");
check(join("a", "bc"), "abd");
check(join("a", "bc"), "ab");
check(join("𝌆", "xy"), "𝌆xy");
check(join("é", "è"), "éè");
check(join("x", "z"), 1);
check("", "");
check(0,-0);
check(NaN, NaN);
out += order;
`,
    true,
    runnerOptions(),
  );
}, 180000);
