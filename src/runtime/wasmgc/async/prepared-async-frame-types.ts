// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { SuspensionMark } from "../../../shared/contracts/frame-auxiliaries.js";
import type { IrBindingId, IrUnitId } from "../../../shared/contracts/ir-identity.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralFunction, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { Import, StructTypeDef, TagDef, WasmFunction } from "../../../wasm/model/module-records.js";

/** Process-local, post-acceptance authority. Never part of PreparedIrProgram. */
export interface PreparedFrameHandle<T extends object> {
  readonly bindingId: IrBindingId;
  readonly target: T;
}
export type PreparedFrameFunction = PreparedFrameHandle<WasmFunction | Import>;

export interface PreparedFrameAllocator {
  function(handle: PreparedFrameFunction): { readonly index: number; readonly target: WasmFunction | Import };
  type(handle: PreparedFrameHandle<StructTypeDef>): { readonly index: number; readonly target: StructTypeDef };
  tag(handle: PreparedFrameHandle<TagDef | Import>): { readonly index: number; readonly target: TagDef | Import };
}

export interface PreparedFrameEmission {
  readonly body: NeutralInstr[];
  local(value: number): number;
  /** Pop a value's carrier into its local and, where the plan keeps the value, its frame field. */
  define(value: number): void;
  call(target: PreparedFrameFunction): NeutralInstr;
  convert(from: ValType, to: ValType): void;
  undefinedValue(): void;
  /** Push the delivered externref from this frame; conversion remains explicit. */
  resumeValue(): void;
}

export interface PreparedFrameConversion {
  readonly from: ValType;
  readonly to: ValType;
  readonly operation:
    | { readonly kind: "identity" }
    | {
        readonly kind: "numeric";
        readonly op: "f64.convert_i32_s" | "f64.convert_i32_u" | "i32.trunc_sat_f64_s" | "f64.promote_f32";
      }
    | { readonly kind: "helper"; readonly target: PreparedFrameFunction };
}

/** Each operation has already been lowered from validated IR. */
export type PreparedFrameOperation = (emission: PreparedFrameEmission) => void;
export interface PreparedFrameSuspendEdge {
  readonly kind: "suspend";
  readonly next: number;
  readonly live: readonly number[];
}
export interface PreparedFrameAwait extends PreparedFrameSuspendEdge {
  readonly awaited: PreparedFrameOperation;
}
/** A generator suspend: a yield's value, or (#8038) the start suspend's function object. */
export interface PreparedFrameYield extends PreparedFrameSuspendEdge {
  readonly yielded: PreparedFrameOperation;
  /** (#8139, #8386) What the step reports where this is no plain yield (`STEP_COMPLETION`). */
  readonly mark?: SuspensionMark;
}
export type PreparedFrameTerminator<S extends PreparedFrameSuspendEdge = PreparedFrameAwait> =
  | S
  | { readonly kind: "resolve"; readonly value: PreparedFrameOperation }
  /** (#8125) A throw: the frame's catch completes it as any throw from its body does. */
  | { readonly kind: "reject"; readonly reason: PreparedFrameOperation }
  | { readonly kind: "goto"; readonly target: number }
  | {
      readonly kind: "branch";
      readonly condition: PreparedFrameOperation;
      readonly whenTrue: number;
      readonly whenFalse: number;
    };

export interface PreparedFrameState<S extends PreparedFrameSuspendEdge = PreparedFrameAwait> {
  readonly id: number;
  readonly resume?: PreparedFrameOperation;
  /** (#8137) Where a throw from the body, or one delivered at the resume, continues; that state binds the thrown value. */
  readonly catchTo?: number;
  /** (#8137) Where a generator's `return(v)` delivered at this resumed state continues; that state binds `v`. */
  readonly returnTo?: number;
  readonly restore: readonly number[];
  readonly body: PreparedFrameOperation;
  readonly terminator: PreparedFrameTerminator<S>;
}

export interface PreparedFramePlan<S extends PreparedFrameSuspendEdge = PreparedFrameAwait> {
  readonly owner: IrUnitId;
  readonly states: readonly PreparedFrameState<S>[];
  readonly handlers: readonly never[];
  /** The values that stand in the frame from their definition on, where a catch entry restores them. */
  readonly kept: ReadonlySet<number>;
  readonly values: readonly {
    readonly id: number;
    readonly type: ValType;
    readonly param?: number;
    readonly spill?: number;
  }[];
}

interface PreparedFrameCommonRuntime {
  readonly reject: PreparedFrameFunction;
}
export type PreparedFrameRuntime =
  | (PreparedFrameCommonRuntime & {
      readonly kind: "host";
      readonly fulfill: PreparedFrameFunction;
      readonly create: PreparedFrameFunction;
      readonly resolve: PreparedFrameFunction;
      readonly react: PreparedFrameFunction;
      readonly wrap: PreparedFrameFunction;
      readonly fulfillCallback: { readonly id: number; readonly target: PreparedFrameHandle<WasmFunction> };
      readonly rejectCallback: { readonly id: number; readonly target: PreparedFrameHandle<WasmFunction> };
      readonly caught: PreparedFrameFunction;
    })
  | (PreparedFrameCommonRuntime & {
      readonly kind: "native";
      /** Complete assimilating PromiseResolve, never the direct fulfillment helper. */
      readonly resolveValue: PreparedFrameFunction;
      readonly promise: PreparedFrameHandle<StructTypeDef>;
      readonly reaction: PreparedFrameHandle<StructTypeDef>;
      readonly enqueue: PreparedFrameFunction;
      readonly markHandled:
        | { readonly kind: "not-required" }
        | { readonly kind: "function"; readonly target: PreparedFrameFunction };
    });

/** Complete physical reservations of every frame kind, supplied by acceptance/materialization. */
export interface PreparedFrameCommonResources {
  readonly owner: IrUnitId;
  readonly allocator: PreparedFrameAllocator;
  readonly frame: PreparedFrameHandle<StructTypeDef>;
  readonly entry: PreparedFrameHandle<WasmFunction>;
  readonly resume: PreparedFrameHandle<WasmFunction>;
  readonly exceptionTag: PreparedFrameHandle<TagDef | Import>;
  /** Includes every callable used by state operations (boxing, helper calls, etc.). */
  readonly operations: readonly PreparedFrameFunction[];
  readonly conversions: readonly PreparedFrameConversion[];
  readonly undefinedSource:
    | { readonly kind: "not-required" }
    | { readonly kind: "helper"; readonly target: PreparedFrameFunction };
  /** The owning backend revalidates semantic plan/current-runtime authority here. */
  assertCurrent(): void;
}

export interface PreparedFrameResources extends PreparedFrameCommonResources {
  readonly resultField: number;
  readonly fulfillStep: PreparedFrameHandle<WasmFunction>;
  readonly rejectStep: PreparedFrameHandle<WasmFunction>;
  readonly runtime: PreparedFrameRuntime;
}

export interface PreparedGeneratorFrameResources extends PreparedFrameCommonResources {
  /** `construct (externref) → externref`; `message` pushes the re-entrancy message as an externref. */
  readonly typeError: { readonly construct: PreparedFrameFunction; readonly message: readonly NeutralInstr[] };
  /** (#8038) The frame's step `(anyref, i32, externref) → (externref, i32)`, its resume over an untyped frame. */
  readonly step: PreparedFrameHandle<WasmFunction>;
  /**
   * (#8038) The realm's `(function, anyref, step) → externref`, which wraps a suspended frame in a generator object
   * linked to the generator function's `prototype`.
   */
  readonly createGenerator: PreparedFrameFunction;
}

export interface PreparedGeneratorFrameOutput {
  readonly entry: NeutralFunction;
  readonly resume: NeutralFunction;
  readonly step: NeutralFunction;
}

export interface PreparedFrameOutput {
  readonly entry: NeutralFunction;
  readonly resume: NeutralFunction;
  readonly fulfillStep: NeutralFunction;
  readonly rejectStep: NeutralFunction;
}

/** C's process-local, accepted IR-to-physical mapping; never serialized. */
export interface PreparedIrFrameMapping {
  readonly values: PreparedFramePlan["values"];
  /** Canonical keys; C authenticates signatures against the reserved objects. */
  readonly callTargets: ReadonlyMap<string, PreparedFrameFunction>;
  readonly callSignatures: ReadonlyMap<string, PreparedIrAsyncCallSignature>;
}
export type PreparedIrAsyncFrameResources = PreparedFrameResources & PreparedIrFrameMapping;
export type PreparedIrGeneratorFrameResources = PreparedGeneratorFrameResources & PreparedIrFrameMapping;

export interface PreparedIrAsyncCallSignature {
  readonly params: readonly ValType[];
  readonly results: readonly ValType[];
}
