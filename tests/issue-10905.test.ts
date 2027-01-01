// Copyright (c) 2027 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect, it } from "vitest";
import { buildToBooleanDefinition, type ToBooleanLayout } from "../src/runtime/wasmgc/values/primitive-layouts.js";

const layout: ToBooleanLayout = {
  schedule: "boolean-first",
  undefinedOnly: true,
  anyValueTypeIdx: 0,
  ordinaryObjectTypeIdx: 1,
  boxBooleanTypeIdx: 2,
  boxNumberTypeIdx: 3,
  anyStringTypeIdx: 4,
  bigIntTypeIdx: 5,
  wideBigIntTypeIdx: 6,
};

function arm(type: number, options = layout) {
  const { body } = buildToBooleanDefinition(options);
  const at = body.findIndex((op) => op.op === "object.is" && op.type === type);
  if (at < 0) return;
  const branch = body[at + 1];
  if (branch?.op !== "if") throw Error("missing carrier branch");
  return branch.then;
}

it("returns constants for the singleton and ordinary receivers before accessing string data", () => {
  const { body } = buildToBooleanDefinition(layout);
  expect(body.flatMap((op) => (op.op === "object.is" ? [op.type] : [])).slice(0, 4)).toEqual([2, 0, 1, 4]);
  for (const [type, value] of [
    [0, 0],
    [1, 1],
    [6, 1],
  ] as const) {
    expect(arm(type)).toEqual([{ op: "i32.const", value }, { op: "return" }]);
  }
});

it("retains the tag read for a general AnyValue and the identity check for HTMLDDA", () => {
  const { undefinedOnly: _, ...general } = layout;
  expect(arm(0, general)).toContainEqual({ op: "record.get", type: 0, field: 0 });
  const emulation = { ...layout, emulatesUndefinedIdx: 0 };
  expect(arm(1, emulation)).toBeUndefined();
  expect(buildToBooleanDefinition(emulation).body).toContainEqual({ op: "call", funcIdx: 0 });
});
