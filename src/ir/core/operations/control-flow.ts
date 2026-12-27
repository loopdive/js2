// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { CARRIED, OPAQUE, READ, READ_I32, type Operations } from "./operation.js";

type ControlFlowKind =
  | `${"while" | "for"}.loop`
  | "loop.param"
  | "br.label"
  | "if"
  | "if.stmt"
  | "labeled.block"
  | "switch"
  | "throw"
  | "try"
  | "early.return";

/** What an instruction with buffers does is what they do, and to write its slots. */
export const CONTROL_FLOW: Operations<ControlFlowKind> = {
  if: {
    operands: { cond: READ_I32, thenValue: CARRIED, elseValue: CARRIED },
    buffers: { then: true, else: true },
    backends: ["linear", "bytecode", "porffor"],
  },
  "if.stmt": {
    operands: { cond: READ_I32 },
    result: "none",
    buffers: { then: true, else: true },
    backends: ["linear", "porffor"],
  },
  "labeled.block": { operands: {}, result: "none", buffers: { body: true }, backends: ["linear"] },
  switch: {
    operands: { disc: READ },
    result: "none",
    buffers: { bodies: true },
    slots: { discSlot: true },
    backends: ["linear"],
  },

  // A loop gives its parameters their values, so none can leave it or stand for another one of the same type.
  "loop.param": { operands: {}, control: true, backends: ["linear", "porffor"] },
  "while.loop": {
    operands: { inits: READ, condValue: READ_I32, nexts: READ },
    result: "none",
    buffers: { params: true, cond: true, body: true },
    backends: ["linear", "porffor"],
  },
  "for.loop": {
    operands: { inits: READ, condValue: READ_I32, nexts: READ },
    result: "none",
    buffers: { params: true, cond: true, body: true, update: true },
    backends: ["linear", "porffor"],
  },
  "br.label": { operands: {}, result: "none", control: true, backends: ["linear", "porffor"] },
  "early.return": {
    operands: { value: { fate: "returned" } },
    result: "none",
    control: true,
    backends: ["linear", "porffor"],
  },

  throw: { operands: { value: OPAQUE }, result: "none", control: true, backends: ["bytecode"] },
  try: {
    operands: {},
    result: "none",
    buffers: { body: true, catchClause: true, finallyBody: true },
    backends: [],
  },
};
