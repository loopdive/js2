// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#7923) A sloppy function that binds its receiver makes the realm hold the global object (an identity-only object).
// Enumerating an identity-only constructor must still answer its keys: the ones its catalog row omits are
// non-enumerable. (#8045) So are the global object's own keys a Script does not declare or create.
import { it } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions, scriptRealmOut } from "./helpers/prepared-node-agreement.js";

it.each(["Number", "String", "Object"])("for-in over %s beside a sloppy receiver binding", async (name) => {
  await agreesWithNode(
    `function E(m){this.message=m;}var out="";for(var x in ${name}){out+=x;}out+=":"+new E("a").message;`,
    true,
    runnerOptions(),
    freshRealmOut,
  );
});

it("enumerates the global object a sloppy call binds (#8045)", async () => {
  await agreesWithNode(
    'function f(){return this;}var out="";for(var k in f()){out+=k;}',
    true,
    runnerOptions(),
    scriptRealmOut,
  );
});
