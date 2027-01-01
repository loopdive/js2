// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { CONVERTED, type IrInstrKind, type OperandRule, type Operations } from "./operation.js";

type DynamicKind = Extract<IrInstrKind, `dyn.${string}`> | "box" | "unbox" | "tag.test";

const LOOKED_AT: OperandRule = { fate: "read", type: "dynamic" };
const COMPARED: OperandRule = { fate: "identity", type: "dynamic" };
/** The operation is a runtime function, of which nothing is known here. */
const PASSED: OperandRule = { fate: "opaque", type: "dynamic" };

/** Values whose type is known only while the program runs, and the operators of JavaScript on them. */
export const DYNAMIC_OPERATIONS: Operations<DynamicKind> = {
  box: { operands: { value: CONVERTED }, backends: [] },
  unbox: { operands: { value: CONVERTED }, backends: [] },
  "tag.test": { operands: { value: { fate: "read" } }, result: "i32", backends: [] },
  "dyn.truthy": { operands: { value: LOOKED_AT }, result: "i32", backends: [] },
  "dyn.undefined": { operands: {}, result: "dynamic", backends: [] },
  "dyn.typeof": { operands: { value: LOOKED_AT }, result: "string", backends: [] },
  // Conversion methods, toJSON and a Symbol.toStringTag getter can run user code.
  "dyn.to_string": { operands: { value: PASSED }, result: "string", runsCode: true, backends: [] },
  "dyn.json_stringify": { operands: { value: PASSED }, runsCode: true, backends: [] },
  "dyn.object_tag": { operands: { value: PASSED }, result: "string", runsCode: true, backends: [] },
  "dyn.construct": { operands: { callee: PASSED, args: PASSED }, result: "dynamic", runsCode: true, backends: [] },
  "dyn.string_carrier": { operands: { value: { ...CONVERTED, type: "dynamic" } }, result: "string", backends: [] },
  // The count of arguments travels in a global that the entry of the callee reads and clears.
  "dyn.arguments_length": { operands: {}, result: "f64", reads: "any", writes: "any", backends: [] },
  "dyn.current_this": { operands: {}, result: "dynamic", reads: "any", backends: [] },
  "dyn.global_object": { operands: {}, result: "dynamic", reads: "any", backends: [] },
  // Both read `prototype` of the target, which may be a getter.
  "dyn.instanceof_fn": { operands: { value: PASSED }, result: "i32", runsCode: true, backends: [] },
  "dyn.instanceof": { operands: { value: PASSED, target: PASSED }, result: "i32", runsCode: true, backends: [] },
  "dyn.publish_argc": { operands: {}, result: "none", reads: "any", writes: "any", backends: [] },
  "dyn.own_property": { operands: { receiver: PASSED, key: PASSED }, result: "i32", runsCode: true, backends: [] },
  // An object becomes a number through its `valueOf`.
  "dyn.to_number": { operands: { value: PASSED }, result: "f64", runsCode: true, backends: [] },
  "dyn.eq": { operands: { lhs: COMPARED, rhs: COMPARED }, result: "i32", runsCode: "loose", backends: [] },
  "dyn.member_get": { operands: { recv: PASSED, key: PASSED }, result: "dynamic", runsCode: true, backends: [] },
  "dyn.member_set": {
    operands: { recv: PASSED, key: PASSED, value: PASSED },
    result: "none",
    runsCode: true,
    backends: [],
  },
};

/** The same reference in another type. */
export const COERCIONS: Operations<"coerce.to_externref" | "coerce.from_externref"> = {
  "coerce.to_externref": { operands: { value: CONVERTED }, backends: [] },
  "coerce.from_externref": { operands: { value: CONVERTED }, backends: [] },
};
