// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { READ, STORED, WRITE, type IrInstrKind, type OperandRule, type Operations } from "./operation.js";

type ObjectKind = Extract<IrInstrKind, `${"fnctor" | "object" | "closure" | "refcell" | "class"}.${string}`>;

/** Code of the program, or its caller's own, has it afterwards. */
const PASSED: OperandRule = { fate: "opaque" };

/** Objects whose fields are known, functions with what they captured, and variables that several functions share. */
export const OBJECT_OPERATIONS: Operations<ObjectKind> = {
  "fnctor.new": {
    operands: { captureArgs: PASSED, args: PASSED, constructorIdentity: PASSED },
    runsCode: true,
    backends: [],
  },
  "fnctor.get": { operands: { value: READ }, reads: { field: "fieldName" }, backends: [] },

  "object.new": { operands: { values: STORED }, creates: true, backends: ["linear", "bytecode", "porffor"] },
  "object.get": {
    operands: { value: READ },
    reads: { field: "name" },
    backends: ["linear", "bytecode", "porffor"],
  },
  "object.set": {
    operands: { value: WRITE, newValue: STORED },
    result: "none",
    writes: { field: "name" },
    backends: ["linear", "bytecode", "porffor"],
  },
  // (#9568) A mark. It never throws, but only an instruction with an effect stays without a result.
  "object.temporary": { operands: { value: PASSED }, result: "none", throws: true, backends: [] },

  "closure.new": { operands: { captures: { fate: "captured" } }, creates: true, backends: [] },
  "closure.cap": { operands: { self: READ }, reads: ["capture"], backends: [] },
  "closure.call": { operands: { callee: PASSED, args: PASSED }, runsCode: true, backends: [] },

  "refcell.new": { operands: { value: STORED }, creates: true, backends: ["linear"] },
  "refcell.get": { operands: { cell: READ }, reads: ["cell"], backends: ["linear"] },
  "refcell.set": { operands: { cell: WRITE, value: STORED }, result: "none", writes: ["cell"], backends: ["linear"] },

  "class.new": { operands: { args: PASSED }, runsCode: true, backends: [] },
  "class.super_init": { operands: { args: PASSED, self: PASSED }, result: "none", runsCode: true, backends: [] },
  "class.super_call": { operands: { receiver: PASSED, args: PASSED }, runsCode: true, backends: [] },
  "class.get": { operands: { value: READ }, reads: { field: "fieldName" }, backends: [] },
  "class.set": {
    operands: { value: WRITE, newValue: STORED },
    result: "none",
    writes: { field: "fieldName" },
    backends: [],
  },
  "class.call": { operands: { receiver: PASSED, args: PASSED }, runsCode: true, backends: [] },
  "class.instanceof": { operands: { value: READ }, result: "i32", reads: ["field __tag"], backends: [] },
  "class.static_call": { operands: { args: PASSED }, runsCode: true, backends: [] },
};

/** Objects of the host, or what stands for them. */
export const EXTERN_OPERATIONS: Operations<Extract<IrInstrKind, `extern.${string}`>> = {
  "extern.new": { operands: { args: PASSED }, runsCode: true, backends: [] },
  "extern.call": { operands: { receiver: PASSED, args: PASSED }, runsCode: true, backends: [] },
  "extern.prop": { operands: { receiver: PASSED }, runsCode: true, backends: [] },
  "extern.propSet": { operands: { receiver: PASSED, value: PASSED }, result: "none", runsCode: true, backends: [] },
  // It throws for a pattern that is none.
  "extern.regex": { operands: {}, creates: true, throws: true, backends: [] },
};
