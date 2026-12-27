// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";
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

it(
  "calls what the program put in place of eval",
  () =>
    agreesWithNode(
      'var out = ""; globalThis.eval = function (text) { out = text; }; eval("missingTarget += 2;");',
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);
