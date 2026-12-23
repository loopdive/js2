// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { afterEach, expect, it, vi } from "vitest";
import { agreesWithNode, freshRealmOut, runnerOptions } from "./helpers/prepared-node-agreement.js";

import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irDynamic, irVal, irVec } from "../src/ir/nodes.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";

afterEach(() => vi.restoreAllMocks());

it("reads returned arguments once and distinguishes missing from null and zero", async () => {
  await agreesWithNode(
    `
    var count=0;
    function values(x){count++; return arguments;}
    var out = "" + (values()[0] === undefined) + "|" + (undefined !== values(null)[0]) +
      "|" + (values(0)[0] !== void 0) + "|" + count;
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("distinguishes an unmatched capture from an empty capture", async () => {
  await agreesWithNode(
    `
    var text = "a";
    var out = "" + (text.match(/a(b)?/)[1] === void 0) + "|" + (text.match(/a(b*)/)[1] !== undefined);
  `,
    true,
    runnerOptions(),
    freshRealmOut,
  );
}, 180000);

it("does not mistake a typed vector load or its box for a dynamic property read", () => {
  const ids = createTestIrFunctionIdentityFactory("indexed-call-undefined");
  const dyn = irDynamic(),
    f64 = irVal({ kind: "f64" });
  const b = new IrFunctionBuilder(ids.next("read"), [dyn], true);
  const object = b.addParam("object", dyn),
    key = b.addParam("key", dyn);
  const vector = b.addParam("vector", irVec(f64, false));
  b.openBlock();
  const index = b.emitConst({ kind: "i32", value: 0 }, irVal({ kind: "i32" }));
  const read = b.emitVecGet(vector, index, f64);
  expect(b.isLastDynamicMemberRead(read)).toBe(false);
  const boxed = b.emitBox(read, dyn);
  expect(b.isLastDynamicMemberRead(boxed)).toBe(false);
  const member = b.emitDynMemberGet(object, key);
  expect(b.isLastDynamicMemberRead(member)).toBe(true);
  expect(b.isLastDynamicMemberRead(boxed)).toBe(false);
  b.terminate({ kind: "return", values: [member] });
  b.finish();
});
