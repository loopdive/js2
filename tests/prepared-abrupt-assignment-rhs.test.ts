// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { agreesWithNode, freshRealmOut, refusal, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each(["", '"use strict";'])("throws from GetValue before PutValue (%s)", async (directive) => {
  const source = `${directive}
var out = "returned";
try { missingLeft = (missingRight); } catch (e) {
  out = (e instanceof ReferenceError) + ":" + e.message;
}`;
  await agreesWithNode(source, true, runnerOptions(), freshRealmOut);
});

it("throws from the RHS when the assignment value is consumed", async () => {
  await agreesWithNode(
    'var out = "returned"; try { String(missingLeft = missingRight); } catch (e) { out = e.message; }',
    true,
    runnerOptions(),
    freshRealmOut,
  );
});

it("keeps valid assignment value and storage", async () => {
  await agreesWithNode('var n = 0; var out = String(n = 3) + ":" + n;', true, runnerOptions(), freshRealmOut);
});

it("keeps writes with a non-abrupt RHS or dynamic lookup on the original refusal path", async () => {
  expect(await refusal("missingLeft = 1;", runnerOptions())).toContain("missingLeft");
  expect(
    await refusal("var home = { missingRight: 4 }; with (home) { missingLeft = missingRight; }", runnerOptions()),
  ).toMatch(/missingLeft|missingRight|with/i);
});
