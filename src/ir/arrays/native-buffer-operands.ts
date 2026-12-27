// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7274) The admission table of the native ArrayBuffer / DataView surface:
 * which constructions, getters and calls the plan (`native-buffer-surface.ts`)
 * may certify, and which operands each accepts. Pure source predicates — the
 * certification of receivers and vars lives in the plan.
 */
import { ts } from "../../ts-api.js";

export type IrNativeBufferClass = "ArrayBuffer" | "DataView";

/**
 * What an operand may be:
 *  - `number`: number-typed; lowers to f64 (or the dynamic carrier);
 *  - `bound`: a number or `undefined`, boxed into the dynamic carrier;
 *  - `flag`: a number, boolean or `undefined`, boxed into the dynamic carrier.
 */
type OperandKind = "number" | "bound" | "flag";

export interface IrNativeBufferGetMember {
  readonly kind: "get";
  readonly fn: string;
  readonly result: "number" | "boolean";
}

export interface IrNativeBufferCallMember {
  readonly kind: "call";
  readonly fn: string;
  /** One kind per adapter operand; an omitted operand is passed as `undefined`. */
  readonly operands: readonly OperandKind[];
  /** The class of the handle the call returns; absent for a dynamic-carrier result. */
  readonly resultClass?: "ArrayBuffer";
}

/** A construction the table admits, before its buffer operand (a DataView's) is certified. */
export type IrNativeBufferConstruct =
  | {
      readonly kind: "construct";
      readonly length: ts.Expression | undefined;
      /** Absent for a fixed buffer (no options, `{}`, or `maxByteLength: undefined`). */
      readonly maxByteLength: ts.Expression | undefined;
    }
  | {
      readonly kind: "construct-view";
      readonly buffer: ts.Expression;
      readonly offset: ts.Expression | undefined;
      readonly length: ts.Expression | undefined;
    };
