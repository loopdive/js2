// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7923) A sloppy function that binds its receiver makes the realm hold the global object (an identity-only object).
// Enumerating an identity-only constructor must still answer its keys: the ones its catalog row omits are
// non-enumerable. The global object's own keys stay unknown, so enumerating it still aborts by its row's name.
import { expect, it } from "vitest";
import { abortsAtRunTime, agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

it.each(["Number", "String", "Object"])("for-in over %s beside a sloppy receiver binding", async (name) => {
  await agreesWithNode(
    `function E(m){this.message=m;}var out="";for(var x in ${name}){out+=x;}out+=":"+new E("a").message;`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
});

it("still aborts a for-in over the global object a sloppy call binds", async () => {
  const frame = await abortsAtRunTime(
    'function f(){return this;}var out="";for(var k in f()){out+=k;}',
    runnerOptions(),
    undefined,
    freshRealmOut,
  );
  expect(frame).toMatch(/:builtins:unmodelled:%GlobalObject%$/);
});
