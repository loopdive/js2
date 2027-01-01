// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10132) The rows of the operations on dynamic values, and what their readers make of them. */
import { expect, it } from "vitest";
import { ownEffectsOf } from "../src/ir/analysis/effects.js";
import { operandUses } from "../src/ir/analysis/operand-fates.js";
import type { IrInstrKind } from "../src/ir/core/instruction-fields.js";
import type { COERCIONS, DYNAMIC_OPERATIONS } from "../src/ir/core/operations/dynamic-values.js";
import { JS_TAG_IDS } from "../src/ir/runtime/js-tag-domain.js";
import type { IrInstr } from "../src/ir/core/nodes.js";
import { describeRows, OF_KIND, problems, sample } from "./helpers/operation-rows.js";

describeRows<keyof (typeof DYNAMIC_OPERATIONS & typeof COERCIONS)>("#10132", {
  box: ["read", "-,-"],
  unbox: ["read", "-,-"],
  "tag.test": ["read", "-,i32"],
  "dyn.truthy": ["read", "dynamic,i32"],
  "dyn.undefined": ["", "dynamic"],
  "dyn.typeof": ["read", "dynamic,string"],
  "dyn.to_string": ["opaque; reads any; writes any", "dynamic,string"],
  "dyn.json_stringify": ["opaque; reads any; writes any", "dynamic,-"],
  "dyn.object_tag": ["opaque; reads any; writes any", "dynamic,string"],
  "dyn.construct": ["opaque,opaque; reads any; writes any", "dynamic,dynamic,dynamic"],
  "dyn.string_carrier": ["carried", "dynamic,string"],
  "dyn.arguments_length": ["reads any; writes any", "f64"],
  "dyn.current_this": ["reads any", "dynamic"],
  "dyn.global_object": ["reads any", "dynamic"],
  "dyn.instanceof_fn": ["opaque; reads any; writes any", "dynamic,i32"],
  "dyn.instanceof": ["opaque,opaque; reads any; writes any", "dynamic,dynamic,i32"],
  "dyn.publish_argc": ["reads any; writes any", "none"],
  "dyn.own_property": ["opaque,opaque; reads any; writes any", "dynamic,dynamic,i32"],
  "dyn.to_number": ["opaque; reads any; writes any", "dynamic,f64"],
  "dyn.eq": ["identity,identity", "dynamic,dynamic,i32"],
  "dyn.member_get": ["opaque,opaque; reads any; writes any", "dynamic,dynamic,dynamic"],
  "dyn.member_set": ["opaque,opaque,opaque; reads any; writes any", "dynamic,dynamic,dynamic,none"],
  "coerce.to_externref": ["read", "-,-"],
  "coerce.from_externref": ["read", "-,-"],
});

const { f64, i32, dynamic, string } = OF_KIND;
const union = { kind: "union", members: [f64!] } as const;
const changed = (kind: IrInstrKind, fields: object, resultType = dynamic!): IrInstr =>
  ({ ...sample(kind, resultType), ...fields }) as IrInstr;

it("#10132 a loose comparison runs code of the program, a strict one does not", () => {
  const loose = changed("dyn.eq", { loose: true }, i32);
  expect(ownEffectsOf(loose)).toMatchObject({ reads: "any", writes: "any" });
  expect(operandUses(loose).map(({ fate }) => fate)).toEqual(["opaque", "opaque"]);
});

it("#10132 what a reference is made of is carried", () => {
  for (const kind of ["box", "unbox", "coerce.to_externref", "coerce.from_externref"] as const)
    expect(operandUses(sample(kind, dynamic!))).toEqual([{ value: 0, fate: "carried" }]);
});

it("#10132 checks each argument of a construction", () => {
  const instr = changed("dyn.construct", { args: [1, 2] });
  expect(problems(instr, [dynamic, dynamic, f64])).toEqual(["dyn.construct args must be dynamic, got f64"]);
});

it.each([
  ["box", {}, dynamic, "box operand is already dynamic"],
  ["box", { toType: f64 }, f64, "box target must be a union or dynamic, got f64"],
  ["box", { toType: union }, i32, "box operand type i32 is not a member of union<f64>"],
  ["unbox", {}, f64, "unbox operand must be a union or dynamic, got f64"],
  ["unbox", {}, union, "unbox on a union operand requires a ValType tag"],
  ["tag.test", { tag: { kind: "i32" } }, union, "tag.test tag i32 is not a member of union<f64>"],
  ["unbox", { tagId: undefined }, dynamic, "unbox on a dynamic operand requires tagId"],
  ["unbox", { tagId: JS_TAG_IDS.Null }, dynamic, "unbox with payload-less partition Null is invalid — use tag.test"],
  [
    "unbox",
    { tag: { kind: "i32" } },
    dynamic,
    "unbox tag i32 is inconsistent with partition NumberF64 (payload kind f64)",
  ],
  ["coerce.from_externref", {}, f64, "coerce.from_externref operand must be externref, got f64"],
] as const)("#10132 %s with %j refuses its operand", (kind, fields, operand, message) => {
  expect(problems(changed(kind, fields, kind === "tag.test" ? i32 : dynamic), [operand])).toContain(message);
});

it("#10132 counts of arguments are counts, and an exact target is a function of the program", () => {
  expect(problems(changed("dyn.arguments_length", { formals: -1 }, f64), [])).toEqual([
    "dyn.arguments_length formals must be a non-negative integer, got -1",
  ]);
  expect(problems({ ...sample("dyn.publish_argc", null), count: 1.5 } as IrInstr, [])).toEqual([
    "dyn.publish_argc count must be a non-negative integer, got 1.5",
  ]);
  const target = { name: "F", binding: { kind: "import" } };
  expect(problems(changed("dyn.instanceof_fn", { target }, i32), [])).toEqual([
    "dyn.instanceof_fn target must be an exact source unit, got import",
  ]);
});

it("#10132 a callable needs the proof of its signature", () => {
  const callable = { kind: "callable", signature: { params: [], returnType: null } } as const;
  const message = "callable projection requires an exact closure/callable signature or ordinary Get result proof";
  expect(problems(changed("coerce.to_externref", {}, callable), [string])).toEqual([message]);
  expect(problems(changed("coerce.to_externref", {}, callable), [callable])).toEqual([]);
  expect(problems(changed("coerce.to_externref", {}, f64), [string])).toEqual([
    "coerce.to_externref resultType must be externref or a callable, got f64",
  ]);
});
