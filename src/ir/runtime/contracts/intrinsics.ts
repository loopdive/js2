// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { IntrinsicDefinition as CoreIntrinsicDefinition } from "../../core/intrinsic-contracts.js";
export type {
  IntrinsicSignature,
  IntrinsicSourceLocation,
  IntrinsicUse,
  IntrinsicVerificationCode,
  IntrinsicVerificationFailure,
} from "../../core/intrinsic-contracts.js";

/**
 * Provider requirements reachable from the thirty-three intrinsic entry points,
 * one per entry point.
 */
export const PURE_MATH_RUNTIME_FEATURES = Object.freeze([
  "math.abs",
  "math.acos",
  "math.acosh",
  "math.asin",
  "math.asinh",
  "math.atan",
  "math.atan2",
  "math.atanh",
  "math.cbrt",
  "math.ceil",
  "math.clz32",
  "math.cos",
  "math.cosh",
  "math.exp",
  "math.expm1",
  "math.f16round",
  "math.floor",
  "math.fround",
  "math.imul",
  "math.log",
  "math.log10",
  "math.log1p",
  "math.log2",
  "math.max",
  "math.min",
  "math.pow",
  "math.round",
  "math.sign",
  "math.sin",
  "math.sinh",
  "math.sqrt",
  "math.tan",
  "math.tanh",
  "math.trunc",
] as const);

export const NUMERIC_COERCION_RUNTIME_FEATURES = Object.freeze(["js.to_uint32"] as const);

/** Feature rows mirror the number-boundary intrinsic IDs 1:1. */
export const NUMBER_BOUNDARY_RUNTIME_FEATURES = Object.freeze(["js.number.box", "js.number.unbox"] as const);

/** Boolean carrier features mirror the semantic intrinsic IDs. */
export const BOOLEAN_BOUNDARY_RUNTIME_FEATURES = Object.freeze(["js.boolean.box", "js.boolean.unbox"] as const);

/** (#3526 F1-S4) The extern undefined-probe feature row, 1:1 with its one ID. */
export const EXTERN_BOUNDARY_RUNTIME_FEATURES = Object.freeze(["js.extern.is_undefined"] as const);

/** (#7354 D1) Dynamic-value feature rows, 1:1 with their intrinsic IDs. */
export const DYNAMIC_VALUE_RUNTIME_FEATURES = Object.freeze([
  "js.value.as_string",
  "js.value.emulate_undefined",
  "js.value.emulates_undefined",
  "js.value.is_boolean",
  "js.value.is_function",
  "js.value.is_number",
  "js.value.is_string",
  "js.value.strict_eq",
  "js.value.string_compare",
  "js.value.to_boolean",
  "js.value.try_i31_difference",
  "js.value.undefined",
  "js.value.unsupported",
  "js.value.unsupported_at",
] as const);

export const INTRINSIC_RUNTIME_FEATURES = Object.freeze([
  ...NUMERIC_COERCION_RUNTIME_FEATURES,
  ...NUMBER_BOUNDARY_RUNTIME_FEATURES,
  ...BOOLEAN_BOUNDARY_RUNTIME_FEATURES,
  ...EXTERN_BOUNDARY_RUNTIME_FEATURES,
  ...DYNAMIC_VALUE_RUNTIME_FEATURES,
  ...PURE_MATH_RUNTIME_FEATURES,
] as const);

export type PureMathRuntimeFeature = (typeof PURE_MATH_RUNTIME_FEATURES)[number];

export type NumericCoercionRuntimeFeature = (typeof NUMERIC_COERCION_RUNTIME_FEATURES)[number];

export type NumberBoundaryRuntimeFeature = (typeof NUMBER_BOUNDARY_RUNTIME_FEATURES)[number];

export type BooleanBoundaryRuntimeFeature = (typeof BOOLEAN_BOUNDARY_RUNTIME_FEATURES)[number];

export type ExternBoundaryRuntimeFeature = (typeof EXTERN_BOUNDARY_RUNTIME_FEATURES)[number];

export type DynamicValueRuntimeFeature = (typeof DYNAMIC_VALUE_RUNTIME_FEATURES)[number];

export type RuntimeFeature = (typeof INTRINSIC_RUNTIME_FEATURES)[number];

/**
 * The certified deterministic Math slice is host-free by construction.
 * Its exhaustive host-capability vocabulary is therefore empty. A later R6
 * family must widen this union before it can request an external capability;
 * `Math.random` cannot accidentally enter through a stringly import name.
 */
export const PURE_MATH_HOST_CAPABILITIES = Object.freeze([] as const);

export type HostCapability = (typeof PURE_MATH_HOST_CAPABILITIES)[number];

export type IntrinsicDefinition = CoreIntrinsicDefinition<RuntimeFeature>;
