// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { ts } from "../src/ts-api.js";
import { detectEarlyErrors } from "../src/compiler/validation.js";

import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

afterEach(() => vi.restoreAllMocks());

function errors(text: string) {
  const file = ts.createSourceFile("update.js", text, ts.ScriptTarget.ESNext, true, ts.ScriptKind.JS);
  return detectEarlyErrors(file, { scriptGoal: true }).filter((error) => error.severity === "error");
}

for (const op of ["++", "--"]) {
  it.each(["\n", "\r", "\r\n", "\u2028", "\u2029", "/*\n*/"])(
    `requires a prefix operand after a line break before ${op} (%j)`,
    (breakText) => {
      expect(errors(`x${breakText}${op};`).map((error) => error.message)).toContain(
        "Expression expected after prefix update operator",
      );
      expect(errors(`x${breakText}${op}y;`)).toEqual([]);
    },
  );

  it(`distinguishes a missing operand from valid prefix and postfix ${op}`, () => {
    expect(errors(op)).toHaveLength(1);
    expect(errors(`x /* same line */ ${op}; ${op}\ny;`)).toEqual([]);
  });
}

it("preserves references and update results through nested parentheses", async () => {
  await agreesWithNode(
    `var x = "2", calls = 0;
var o = {n: 5};
function key() { calls++; return "n"; }
var a = ((x))++;
var b = --(x);
var c = ((o[key()]))--;
var d = ++(o.n);
var out = [typeof a, a, b, x, c, d, o.n, calls].join();`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);
