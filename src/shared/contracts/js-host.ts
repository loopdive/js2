// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";

export const OPERAND = VALUE_BRIDGE_PREFIX + "host_step";

const ref = "externref";
const text = { params: [ref], results: [] } as const;
const lookup = { params: [ref], results: [ref] } as const;
export const JS_IMPORTS = {
  "js-console": {
    Console_logNumber: { params: ["f64"], results: [] },
    Console_logText: text,
  },
  "js-errors": {
    Throw_Error: text,
    Throw_TypeError: text,
    Throw_RangeError: text,
    Throw_SyntaxError: text,
  },
  "mounted-dom": {
    Page_createElement: lookup,
    Page_appendChild: { params: [ref, ref], results: [] },
    Page_body: { params: [], results: [ref] },
    Page_getElementById: lookup,
    Page_querySelector: lookup,
    Page_getText: lookup,
    Page_setText: { params: [ref, ref], results: [] },
  },
} as const;

export const JS_OPERATIONS = { ...JS_IMPORTS["js-console"], ...JS_IMPORTS["js-errors"], ...JS_IMPORTS["mounted-dom"] };
export type JsOperation = keyof typeof JS_OPERATIONS;
/** Each site consumes at most one numeric operand from the IR. References stay on the Wasm stack. */
export type HostStep = readonly (
  | JsOperation
  | { literal: string }
  | { operand: string }
  | { save: number }
  | { read: number }
)[];
export interface HostProgram {
  readonly steps: readonly HostStep[];
  /** A single exported procedure or, when absent, the top-level script. */
  readonly procedure?: string;
}
export const jsCapabilities = Object.keys(JS_IMPORTS) as (keyof typeof JS_IMPORTS)[];
export const jsCapability = (name: JsOperation) => jsCapabilities.find((id) => Object.hasOwn(JS_IMPORTS[id], name))!;
