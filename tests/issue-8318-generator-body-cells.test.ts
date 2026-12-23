// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/callable-bindings.js";
import { GENERATOR_SUSPENSION, prepareLinearSuspendingIrFunction } from "../src/ir/async/async-linear-prepare.js";
import { irVal } from "../src/ir/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

afterEach(() => vi.restoreAllMocks());

it(
  "separates parameter and body closures across distinct generator instances",
  () =>
    agreesWithNode(
      `
var x = "outside", param, body;
function* g(a = param = function(){return x;}) {
  var x = "inside";
  body = function(){return x;};
}
var first = g(), p = param;
var out = p() + "|" + typeof body;
first.next();
var b = body;
g().next();
out += "|" + b() + "|" + (b === body) + "|" + body() + "|" + p();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "initializes a hoisted function before calling it in a generator",
  () =>
    agreesWithNode(
      `
var g = function* () { yield f(); function f() { return 3; } };
var it = g();
var out = "" + it.next().value + "|" + it.next().done;
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it(
  "keeps the captured cell live through later calls after completion",
  () =>
    agreesWithNode(
      `
var bump;
function* g() {var n=7; bump=function(){return ++n;};}
var it=g(); var out=typeof bump;
it.next(); var first=bump; g().next(); out+="|"+first()+"|"+bump()+"|"+first();
`,
      true,
      runnerOptions(),
      freshRealmOut,
    ),
  180000,
);

it.each([true, false])("emits a void publication before the following plan constant (frame-held: %s)", (held) => {
  const ids = createTestIrFunctionIdentityFactory("issue-8318");
  const b = new IrFunctionBuilder(ids.next("owner"), [], false);
  // Exercise raw IR as well as the frame-held references emitted since #8348.
  b.setFuncKind("generator");
  const fn = b.addParam("fn", irVal({ kind: "externref" }));
  const num = irVal({ kind: "f64" });
  const n = b.addParam("n", num);
  b.openBlock();
  b.emitGenStart(fn);
  if (!held) b.setFuncKind("regular");
  const c = b.emitRefCellNew(n, num);
  b.emitRefCellSet(c, n);
  const f = b.emitClosureNew(irUnitFuncRef(ids.next("read")), { params: [], returnType: num }, [b.typeOf(c)], [c]);
  b.emitCall(irUnitFuncRef(ids.next("publish")), [f], null);
  const one = b.emitConst({ kind: "f64", value: 1 }, num);
  if (!held) b.setFuncKind("generator");
  b.emitGenYield(one);
  b.terminate({ kind: "return", values: [] });
  const prepared = prepareLinearSuspendingIrFunction(b.finish(), GENERATOR_SUSPENSION);
  expect(prepared?.stateFunctions.flatMap((h) => h.blocks.flatMap((block) => block.instrs.map((i) => i.kind)))).toEqual(
    held
      ? [
          "refcell.new",
          "coerce.to_externref",
          "coerce.from_externref",
          "refcell.set",
          "coerce.from_externref",
          "closure.new",
          "coerce.to_externref",
          "coerce.from_externref",
          "call",
        ]
      : ["refcell.new", "refcell.set", "closure.new", "call"],
  );
});
