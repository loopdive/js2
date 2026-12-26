// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions, refusal } from "./helpers/prepared-node-agreement.js";
import { literalDynamicCodeTexts } from "../src/ir/eval/literal-dynamic-code.js";

afterEach(() => vi.restoreAllMocks());

it.each(["", '"use strict";'])(
  "reads the missing binding before compound assignment in %s",
  async (directive) => {
    const source = `${directive} var out="none"; function run(){try{eval("missingTarget *= 4;")}catch(e){out=String(e instanceof ReferenceError)}} run();`;
    await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
  },
  180000,
);

it.each([
  'function run(missingTarget){eval("missingTarget += 2;")}',
  'function run(){eval("missingTarget += 2;");var missingTarget;}',
  'try{}catch(missingTarget){eval("missingTarget += 2;")}',
  'with({}){eval("missingTarget += 2;")}',
  'function run(){eval("arguments += 2;")}',
  'function run(){eval("missingTarget += 2; other();")}',
])("does not separate a caller binding or a second statement in %s", (source) => {
  expect(literalDynamicCodeTexts("test.js", source, true).filter((row) => row.kind === "eval")).toEqual([]);
});

it.each(["var missingTarget=1;", "globalThis.missingTarget=1;"])(
  "stores into a mutable global in %s",
  (prefix) =>
    agreesWithNode(
      `${prefix} eval("missingTarget += 2;"); var out = typeof missingTarget + globalThis.missingTarget;`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it("refuses the text where the program replaces eval", async () => {
  expect(await refusal('globalThis.eval=function(){}; eval("missingTarget += 2;");', runnerOptions())).toMatch(
    /unresolvable reference|not pristine|no eval provider|"eval" is not in scope/,
  );
}, 180000);
