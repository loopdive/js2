// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ARRAY_LITERALS } from "../../../shared/contracts/array-literals.js";
import { SYSTEM_CONTRACTS, type SystemContract } from "../../../shared/contracts/system-calls.js";
import type {
  RuntimeBackend,
  RuntimeTarget,
  FrozenRuntimeManifestPolicy,
} from "../../../runtime/contracts/provider-policy.js";
import type { AsyncRuntimeProviderId } from "../../../runtime/contracts/async-provider-schema.js";
import type {
  RuntimeHostCapabilityFuncFamilyId,
  RuntimeHostCapabilityFuncId,
  RuntimeHostCapabilityGlobalId,
  RuntimeHostCapabilityId,
  RuntimeHostCapabilityRecord,
} from "../../../runtime/contracts/host-capability-schema.js";
import type { AsyncRuntimeFeature } from "../../core/async-intents.js";
import type {
  IrIntrinsicBackendComposite,
  IrIntrinsicBackendOp,
  IrIntrinsicBackendSequence,
} from "../../core/nodes.js";
import type { IntrinsicSignature, IntrinsicUse, RuntimeFeature as IntrinsicRuntimeFeature } from "./intrinsics.js";

export type RuntimeFeature =
  | IntrinsicRuntimeFeature
  | AsyncRuntimeFeature
  | GeneratorNumberBoxRuntimeFeature
  | StringCompareRuntimeFeature
  | StringEqRuntimeFeature
  | StringLenRuntimeFeature
  | StringConcatRuntimeFeature
  | StringCharCodeAtRuntimeFeature
  | StringConcatManyRuntimeFeature
  | StringConstRuntimeFeature
  | HostCallbackWrapRuntimeFeature
  | FunctionPrototypeCallRuntimeFeature
  | NativeAsyncCallableRuntimeFeature
  | "js.closure.method"
  | "js.closure.apply-vector"
  | "js.closure.undefined"
  | "js.closure.receiver"
  | "js.closure.arguments-length"
  | "js.closure.publish-argc"
  | "js.closure.publish-extras"
  | "js.closure.vector"
  | "js.closure.argument-extra"
  | "js.closure.extras-vector"
  | "js.closure.publish-construct"
  | "js.closure.take-new-target"
  | "js.closure.install-builtin-caller"
  | "js.closure.argument"
  | "js.closure.argument-count"
  | "js.closure.apply-arguments"
  | "js.closure.arguments"
  | "js.closure.bind"
  | "js.closure.bound"
  | "js.closure.argument-list"
  | VectorCallableRuntimeFeature
  | OrdinaryObjectRuntimeFeature
  | NumberRemainderRuntimeFeature
  | "js.number.from-value"
  | ReferenceErrorRuntimeFeature;

export type HostCapabilityId = RuntimeHostCapabilityId;

/** (#8427) A native provider serves both: its body is neutral, and the backend is chosen below it. */
export const RUNTIME_BACKENDS = Object.freeze<readonly RuntimeBackend[]>(["linear", "wasmgc"]);

export const RUNTIME_BACKEND_REQUIREMENTS = Object.freeze([
  "async.native.drive",
  "async.native.number-boundary",
  "async.native.undefined",
] as const);

export type RuntimeBackendRequirement = (typeof RUNTIME_BACKEND_REQUIREMENTS)[number];

export const PURE_MATH_RUNTIME_PROVIDER_IDS = Object.freeze([
  "backend.f64.abs",
  "backend.f64.ceil",
  "backend.f64.floor",
  "backend.f64.fround",
  "backend.f64.sqrt",
  "backend.f64.trunc",
  "backend.math.clz32",
  "backend.math.imul",
  "backend.math.max",
  "backend.math.min",
  "selfhost.math.acos",
  "selfhost.math.acosh",
  "selfhost.math.asin",
  "selfhost.math.asinh",
  "selfhost.math.atan",
  "selfhost.math.atan2",
  "selfhost.math.atanh",
  "selfhost.math.cbrt",
  "selfhost.math.cos",
  "selfhost.math.cosh",
  "selfhost.math.exp",
  "selfhost.math.expm1",
  "selfhost.math.f16round",
  "selfhost.math.log",
  "selfhost.math.log10",
  "selfhost.math.log1p",
  "selfhost.math.log2",
  "selfhost.math.pow",
  "selfhost.math.round",
  "selfhost.math.sign",
  "selfhost.math.sin",
  "selfhost.math.sinh",
  "selfhost.math.tan",
  "selfhost.math.tanh",
] as const);

export type MathRuntimeProviderId = (typeof PURE_MATH_RUNTIME_PROVIDER_IDS)[number];

export const NUMERIC_COERCION_RUNTIME_PROVIDER_IDS = Object.freeze(["backend.js.to_uint32"] as const);

export type NumericCoercionRuntimeProviderId = (typeof NUMERIC_COERCION_RUNTIME_PROVIDER_IDS)[number];

/** (#3526 F1-S1) One provider per admitted number-boundary policy arm. */
export const NUMBER_BOUNDARY_RUNTIME_PROVIDER_IDS = Object.freeze([
  "host.js.number.box",
  "native.js.number.box",
  "host.js.number.unbox",
  "native.js.number.unbox",
] as const);

export type NumberBoundaryRuntimeProviderId = (typeof NUMBER_BOUNDARY_RUNTIME_PROVIDER_IDS)[number];

/** Explicit host boxing and native Boolean carrier providers. */
export const BOOLEAN_BOUNDARY_RUNTIME_PROVIDER_IDS = Object.freeze([
  "host.js.boolean.box",
  "native.js.boolean.box",
  "native.js.boolean.unbox",
] as const);

export type BooleanBoundaryRuntimeProviderId = (typeof BOOLEAN_BOUNDARY_RUNTIME_PROVIDER_IDS)[number];

/** (#3526 F1-S4) One provider per admitted externref undefined-probe arm. */
export const EXTERN_BOUNDARY_RUNTIME_PROVIDER_IDS = Object.freeze([
  "host.js.extern.is_undefined",
  "native.js.extern.is_undefined",
] as const);

export type ExternBoundaryRuntimeProviderId = (typeof EXTERN_BOUNDARY_RUNTIME_PROVIDER_IDS)[number];

/** (#7354 D1) The dynamic-value operations have one native arm each. */
export const DYNAMIC_VALUE_RUNTIME_PROVIDER_IDS = Object.freeze([
  "native.js.value.as_string",
  "native.js.value.emulate_undefined",
  "native.js.value.emulates_undefined",
  "native.js.value.is_boolean",
  "native.js.value.is_function",
  "native.js.value.is_number",
  "native.js.value.is_string",
  "native.js.value.strict_eq",
  "native.js.value.string_compare",
  "native.js.value.to_boolean",
  "native.js.value.try_i31_difference",
  "native.js.value.undefined",
  "native.js.value.unsupported",
  "native.js.value.unsupported_at",
] as const);

export type DynamicValueRuntimeProviderId = (typeof DYNAMIC_VALUE_RUNTIME_PROVIDER_IDS)[number];

/**
 * (#3526 F1-S3) The generator return seam's boxing requirement.
 *
 * This family has NO intrinsic instruction: the demand is carried by a
 * `gen.setReturn` whose stashed value is numeric, and it is requested at
 * manifest freeze the way an async plan requests its runtime intents. The
 * feature exists so the frozen manifest — not a hardcoded runtime symbol at
 * the attachment site — is the authority for which boxer answers the seam.
 */
export const GENERATOR_NUMBER_BOX_RUNTIME_FEATURES = Object.freeze(["js.generator.number-box"] as const);

export type GeneratorNumberBoxRuntimeFeature = (typeof GENERATOR_NUMBER_BOX_RUNTIME_FEATURES)[number];

/** (#3526 F1-S3) One provider per admitted generator-number-box policy arm. */
export const GENERATOR_NUMBER_BOX_RUNTIME_PROVIDER_IDS = Object.freeze([
  "host.js.generator.number-box",
  "native.js.generator.number-box",
] as const);

export type GeneratorNumberBoxRuntimeProviderId = (typeof GENERATOR_NUMBER_BOX_RUNTIME_PROVIDER_IDS)[number];

/**
 * (#3526 F2-S1) The string relational compare seam's requirement.
 *
 * Like the generator boxing feature this family has NO intrinsic instruction:
 * from-ast emits a plain `call` through the `__ir_str_compare` sentinel func-ref
 * (`IR_STRING_COMPARE_FN`), so the demand is requested at manifest freeze rather
 * than collected from an `intrinsic` use. The feature exists so the frozen
 * manifest — not a `ctx.nativeStrings` read inside the resolve-time provider
 * table — is the authority for which helper answers the seam.
 */
export const STRING_COMPARE_RUNTIME_FEATURES = Object.freeze(["js.string.compare"] as const);

export type StringCompareRuntimeFeature = (typeof STRING_COMPARE_RUNTIME_FEATURES)[number];

/** (#3526 F2-S1) One provider per admitted string-compare policy arm. */
export const STRING_COMPARE_RUNTIME_PROVIDER_IDS = Object.freeze([
  "host.js.string.compare",
  "native.js.string.compare",
] as const);

export type StringCompareRuntimeProviderId = (typeof STRING_COMPARE_RUNTIME_PROVIDER_IDS)[number];

/**
 * (#3526 F2-S3) The string equality seam's requirement.
 *
 * `string.eq` IS an IR instruction, unlike the compare — but the CALLABLE it
 * resolves through is still a plain `call` on the `__ir_string_equals` sentinel
 * func-ref, and the `intrinsic` walk that collects uses sees no `intrinsic`
 * here. So the demand is requested at freeze from a `string.eq` instruction
 * scan, exactly as the compare's is from a `call` scan.
 */
export const STRING_EQ_RUNTIME_FEATURES = Object.freeze(["js.string.eq"] as const);

export type StringEqRuntimeFeature = (typeof STRING_EQ_RUNTIME_FEATURES)[number];

/** (#3526 F2-S3) One provider per admitted string-equality policy arm. */
export const STRING_EQ_RUNTIME_PROVIDER_IDS = Object.freeze(["host.js.string.eq", "native.js.string.eq"] as const);

export type StringEqRuntimeProviderId = (typeof STRING_EQ_RUNTIME_PROVIDER_IDS)[number];

/**
 * (#3526 F2-S4) The string length seam's requirement.
 *
 * `string.len` is an IR instruction like `string.eq`, and like it resolves
 * through no `intrinsic`, so the demand is requested at freeze from a
 * `string.len` instruction scan. Unlike either family-2 predecessor it is not a
 * callable symbol at all on the native side — nothing in the resolve table
 * names it — so the physical choice lives entirely on the instruction's
 * attached provider. The feature exists so the frozen manifest, not a
 * `ctx.nativeStrings` read inside the attachment pass, is the authority.
 */
export const STRING_LEN_RUNTIME_FEATURES = Object.freeze(["js.string.len"] as const);

export type StringLenRuntimeFeature = (typeof STRING_LEN_RUNTIME_FEATURES)[number];

/** (#3526 F2-S4) One provider per admitted string-length policy arm. */
export const STRING_LEN_RUNTIME_PROVIDER_IDS = Object.freeze(["host.js.string.len", "native.js.string.len"] as const);

export type StringLenRuntimeProviderId = (typeof STRING_LEN_RUNTIME_PROVIDER_IDS)[number];

/**
 * (#3526 F2-S5) The string concatenation seam's requirements — the first seam
 * in the catalogue with TWO features, one per concat MODE.
 *
 * `string.concat` is an IR instruction like `string.eq` and `string.len`, and
 * like them it resolves through no `intrinsic`, so the demand is requested at
 * freeze from a `string.concat` instruction scan. What is new is that the
 * instruction carries a `concatMode`, and the producer already maps that mode
 * onto one of two callable symbols (`__ir_string_concat` /
 * `__ir_string_concat_owned`). The two features mirror that mapping exactly, so
 * the frozen manifest can say which of the two helpers a module actually needs
 * instead of pretending every concatenating module needs both.
 */
export const STRING_CONCAT_RUNTIME_FEATURES = Object.freeze(["js.string.concat", "js.string.concat.owned"] as const);

export type StringConcatRuntimeFeature = (typeof STRING_CONCAT_RUNTIME_FEATURES)[number];

/** (#3526 F2-S5) One provider per admitted arm — two authorities × two modes. */
export const STRING_CONCAT_RUNTIME_PROVIDER_IDS = Object.freeze([
  "host.js.string.concat",
  "host.js.string.concat.owned",
  "native.js.string.concat",
  "native.js.string.concat.owned",
] as const);

export type StringConcatRuntimeProviderId = (typeof STRING_CONCAT_RUNTIME_PROVIDER_IDS)[number];

/**
 * (#3526 F2-S7) The guarded `charCodeAt` seam's requirement — ONE feature.
 *
 * Unlike its four family-2 predecessors this seam has TWO producers: an
 * `intrinsic` `call` whose plan-time symbol already names the lane
 * (`__jsstr_charCodeAt` / `__str_charCodeAt`) and a `string.char_code_at`
 * instruction minted only with receiver-encoding evidence. Neither is an
 * `intrinsic` INSTRUCTION, so the demand is requested at freeze from a scan
 * that counts both — an instr-only scan would freeze a row for the handful of
 * instruction cells and leave every plan-path cell with nothing to verify
 * against.
 */
export const STRING_CHAR_CODE_AT_RUNTIME_FEATURES = Object.freeze(["js.string.char_code_at"] as const);

export type StringCharCodeAtRuntimeFeature = (typeof STRING_CHAR_CODE_AT_RUNTIME_FEATURES)[number];

/** (#3526 F2-S7) One provider per admitted charCodeAt policy arm. */
export const STRING_CHAR_CODE_AT_RUNTIME_PROVIDER_IDS = Object.freeze([
  "host.js.string.char_code_at",
  "native.js.string.char_code_at",
] as const);

export type StringCharCodeAtRuntimeProviderId = (typeof STRING_CHAR_CODE_AT_RUNTIME_PROVIDER_IDS)[number];

/**
 * (#3526 F2-S6) The BATCHED many-arity seam's requirement — ONE feature for an
 * unbounded family of arities.
 *
 * One feature and not one per arity, because the arity is a property of the
 * individual CALL, not of the crossing: the host record derives its field from
 * the arity and the native row's range bounds it, so a module that fuses a
 * 3-leaf and a 7-leaf tree needs the same authority twice, not two authorities.
 * The frozen manifest still records WHICH arities were demanded, through the
 * demand scan that requests this feature.
 */
export const STRING_CONCAT_MANY_RUNTIME_FEATURES = Object.freeze(["js.string.concat.many"] as const);

export type StringConcatManyRuntimeFeature = (typeof STRING_CONCAT_MANY_RUNTIME_FEATURES)[number];

/** (#3526 F2-S6) One provider per admitted authority; the arity is not a row axis. */
export const STRING_CONCAT_MANY_RUNTIME_PROVIDER_IDS = Object.freeze([
  "host.js.string.concat.many",
  "native.js.string.concat.many",
] as const);

export type StringConcatManyRuntimeProviderId = (typeof STRING_CONCAT_MANY_RUNTIME_PROVIDER_IDS)[number];

/**
 * The native helper family's inclusive arity range — the ONE place it is
 * written. `src/codegen/native-batched-concat.ts` imports it (that file mints
 * `__str_concat_<arity>` and used to own the bound), and the pass's ceiling is
 * derived from it by {@link stringConcatManyArityCap}. The `joinNine` fence in
 * `tests/issue-4566-standalone-algorithms-module-init.test.ts` is what pins the
 * upper bound behaviourally.
 */
export const STRING_CONCAT_MANY_NATIVE_ARITY = Object.freeze({ min: 3, max: 8 } as const);

/** Every arity of {@link STRING_CONCAT_MANY_NATIVE_ARITY}, in ascending order. */
export const STRING_CONCAT_MANY_NATIVE_ARITIES: readonly number[] = Object.freeze(
  Array.from(
    { length: STRING_CONCAT_MANY_NATIVE_ARITY.max - STRING_CONCAT_MANY_NATIVE_ARITY.min + 1 },
    (_, index) => STRING_CONCAT_MANY_NATIVE_ARITY.min + index,
  ),
);

/**
 * (#3526 F2-S8) The string LITERAL STORAGE seam's requirements — TWO features,
 * one per import NAMESPACE, not one per authority.
 *
 * `js.string.const` is the surrogate-free literal (`string_constants."hello"`,
 * field = the literal text); `js.string.const.utf16` is the lone-surrogate
 * literal (#2880), which cannot be its own import field name and is keyed by
 * the hex of its UTF-16 code units in `string_constants16`.
 *
 * Two features rather than one host row requesting both capabilities, because
 * the frozen manifest's `hostCapabilityRecords` is a claim about what the
 * module imports: a surrogate-free module freezes only `js.string.const` and
 * names exactly the one namespace it needs. One row asking for both would make
 * every host module claim `string_constants16`. The utf16 split stays a
 * per-literal DERIVATION inside the host arm — requested as a feature, never
 * offered as an ARM — exactly as F2-S5 keeps `owned-append` a row fact.
 */
export const STRING_CONST_RUNTIME_FEATURES = Object.freeze(["js.string.const", "js.string.const.utf16"] as const);

export type StringConstRuntimeFeature = (typeof STRING_CONST_RUNTIME_FEATURES)[number];

/** (#3526 F2-S8) One provider per admitted arm — two authorities × two namespaces. */
export const STRING_CONST_RUNTIME_PROVIDER_IDS = Object.freeze([
  "host.js.string.const",
  "host.js.string.const.utf16",
  "native.js.string.const",
  "native.js.string.const.utf16",
] as const);

export type StringConstRuntimeProviderId = (typeof STRING_CONST_RUNTIME_PROVIDER_IDS)[number];

/**
 * (#3526 F3-S1) Family 3's first feature. Like every family-2 sibling it
 * carries no intrinsic instruction — the crossing is a `call` on the host lane
 * and NOTHING at all on the exact standalone-DOM one — so the demand arrives
 * through `requestFeature` off the `closure.new` population rather than off an
 * instruction the manifest could resolve a provider for.
 */
export const HOST_CALLBACK_WRAP_RUNTIME_FEATURES = Object.freeze(["js.callback.wrap"] as const);

export type HostCallbackWrapRuntimeFeature = (typeof HOST_CALLBACK_WRAP_RUNTIME_FEATURES)[number];

/** (#3526 F3-S1) One provider per admitted host-callback-wrap policy arm. */
export const HOST_CALLBACK_WRAP_RUNTIME_PROVIDER_IDS = Object.freeze([
  "host.callback.wrap",
  "native.callback.dispatch",
] as const);

export type HostCallbackWrapRuntimeProviderId = (typeof HOST_CALLBACK_WRAP_RUNTIME_PROVIDER_IDS)[number];

/**
 * (#3526 F3-S3) The `%Function.prototype%` call seam's requirement.
 *
 * Like the generator boxing and callback-maker features this family carries NO
 * intrinsic instruction — from-ast emits a plain zero-arg `call` through the
 * `__function_prototype_call` runtime symbol — so the demand is requested at
 * manifest freeze from a scan of the built functions rather than arriving as an
 * `IntrinsicUse`.
 */
export const FUNCTION_PROTOTYPE_CALL_RUNTIME_FEATURES = Object.freeze(["js.function.prototype.call"] as const);

export type FunctionPrototypeCallRuntimeFeature = (typeof FUNCTION_PROTOTYPE_CALL_RUNTIME_FEATURES)[number];

/**
 * (#3526 F3-S3) ONE provider id: the seam has a single admitting arm, so there
 * is no host sibling to select between.
 */
export const FUNCTION_PROTOTYPE_CALL_RUNTIME_PROVIDER_IDS = Object.freeze([
  "native.js.function.prototype.call",
] as const);

export type FunctionPrototypeCallRuntimeProviderId = (typeof FUNCTION_PROTOTYPE_CALL_RUNTIME_PROVIDER_IDS)[number];

export const REFERENCE_ERROR_RUNTIME_FEATURES = Object.freeze(["error.reference.construct"] as const);

export type ReferenceErrorRuntimeFeature = (typeof REFERENCE_ERROR_RUNTIME_FEATURES)[number];

export const REFERENCE_ERROR_RUNTIME_PROVIDER_IDS = Object.freeze([
  "host.error.reference.construct",
  "native.error.reference.construct",
] as const);

export type ReferenceErrorRuntimeProviderId = (typeof REFERENCE_ERROR_RUNTIME_PROVIDER_IDS)[number];

/** The stdout sink's feature: a `console.log` line (#7709: the Prepared console's methods too). */
export const NATIVE_STDOUT_APPEND_FEATURE = "async.native.console-append";
/** Whole-program builtin demands; deliberately not async frame runtime intents. */
export const NATIVE_ASYNC_CALLABLE_RUNTIME_FEATURES = Object.freeze([
  "async.native.delay",
  "async.native.all",
  "async.native.clock-zero",
  "async.native.number-to-string",
  NATIVE_STDOUT_APPEND_FEATURE,
] as const);

export type NativeAsyncCallableRuntimeFeature = (typeof NATIVE_ASYNC_CALLABLE_RUNTIME_FEATURES)[number];

export const NATIVE_ASYNC_CALLABLE_RUNTIME_PROVIDER_IDS = Object.freeze([
  "native.async.delay",
  "native.async.all",
  "native.async.clock-zero",
  "native.async.number-to-string",
  "native.async.console-append",
] as const);

export type NativeAsyncCallableRuntimeProviderId = (typeof NATIVE_ASYNC_CALLABLE_RUNTIME_PROVIDER_IDS)[number];

/** What the program's own arrays can hold. */
const ARRAY_ELEMENTS = ["f64", "externref", "i32", "instance"] as const;

/** The vector helpers, each with the carriers of the elements that it takes; not a general vector or allocation catalog. */
export const VECTOR_HELPERS = Object.freeze({
  "elem-set": ARRAY_ELEMENTS,
  append: ["f64"],
  slice: ARRAY_ELEMENTS,
  fill: ARRAY_ELEMENTS,
  reverse: ["f64"],
  "new-filled": ARRAY_ELEMENTS,
  // (#9091) How the elements of a typed array lie in a vector.
  "new-typed": ["i8", "i16", "i32", "f32", "f64"],
} as const);
export type VectorHelper = keyof typeof VECTOR_HELPERS;
export type VectorHelperElement<Helper extends VectorHelper> = (typeof VECTOR_HELPERS)[Helper][number];
export type VectorCallable = { [Helper in VectorHelper]: `${Helper}.${VectorHelperElement<Helper>}` }[VectorHelper];
export type VectorCallableRuntimeFeature = `js.vector.${VectorCallable}`;
export const VECTOR_CALLABLE_RUNTIME_FEATURES = Object.freeze(
  Object.entries(VECTOR_HELPERS)
    .flatMap(([helper, elements]) => elements.map((element) => `js.vector.${helper}.${element}`))
    .sort() as VectorCallableRuntimeFeature[],
);
export type VectorCallableRuntimeProviderId = `native.${VectorCallableRuntimeFeature}`;
export const VECTOR_CALLABLE_RUNTIME_PROVIDER_IDS: readonly VectorCallableRuntimeProviderId[] = Object.freeze(
  VECTOR_CALLABLE_RUNTIME_FEATURES.map((feature) => `native.${feature}` as const),
);

/** Semantic declarations only; no physical provider is granted by this catalogue. */
const OBJECT_FEATURES = Object.freeze([
  "js.object.create-default",
  "js.object.create-arguments",
  "js.object.bind-argument",
  "js.object.read-parameter",
  "js.object.write-parameter",
  "js.object.create-null",
  "js.object.create-with-prototype",
  "js.object.define-data",
  "js.object.define-accessor",
  "js.object.define-attributes",
  "js.object.well-known-symbol",
  "js.object.get",
  "js.object.data-property",
  "js.object.get-index",
  "js.object.has-index",
  "js.object.set-index",
  "js.object.create-index",
  "js.object.delete-index",
  "js.object.key-path-unresolved",
  "js.object.try-array-push-one",
  "js.object.try-array-pop",
  "js.object.try-array-shift",
  "js.object.try-array-unshift-one",
  "js.object.try-append-range",
  "js.object.dense-elements",
  "js.object.dense-length",
  "js.object.dense-unit",
  "js.object.dense-number",
  "js.object.dense-element",
  "js.object.try-array-tail-read",
  "js.object.try-array-backward-mask-scan",
  "js.object.try-scope-scan-guard",
  "js.object.try-element-field-read",
  "js.object.try-read-string-prototype-data",
  "js.object.try-cursor-slice-advance",
  "js.object.try-read-function-prototype-data",
  "js.object.try-read-collection-method",
  "js.object.try-read-symbol-method",
  "js.object.keep-key-hash",
  "js.object.try-array-has-own",
  "js.object.try-read-own-data",
  "js.object.try-read-fixed-data",
  "js.object.try-read-array-test",
  "js.object.try-write-own-data",
  "js.object.try-copy-own-data",
  "js.object.try-copy-four-own-data",
  "js.object.try-replace-data-pair",
  "js.object.has",
  "js.object.global-binding-object",
  "js.object.create-realm",
  "js.object.create-type-error",
  "js.object.set",
  "js.object.set-primitive",
  "js.object.try-initialize-fresh",
  "js.object.try-initialize-fresh-three",
  "js.object.has-brand",
  "js.object.is-ordinary-carrier",
  "js.object.create-date",
  "js.object.date-time",
  "js.object.set-date-time",
  "js.object.date-utc",
  "js.object.date-component",
  "js.object.date-to-string",
  "js.object.date-part-text",
  "js.object.date-locale-text",
  "js.object.date-parse",
  "js.object.date-iso-string",
  "js.object.to-index",
  "js.object.create-array-buffer",
  "js.object.create-data-view",
  "js.object.data-view-length",
  "js.object.data-view-get",
  "js.object.data-view-set",
  "js.object.data-view-get-bigint",
  "js.object.data-view-set-bigint",
  "js.object.buffer-slice-length",
  "js.object.buffer-slice-copy",
  "js.object.detach-array-buffer",
  "js.object.create-typed-array",
  "js.object.create-typed-array-view",
  "js.object.typed-array-length",
  "js.object.typed-array-set",
  "js.object.typed-array-key",
  "js.object.typed-array-tag",
  "js.object.typed-array-count",
  "js.object.typed-array-element",
  "js.object.typed-array-buffer",
  "js.object.typed-array-byte-offset",
  "js.object.typed-array-copy",
  "js.object.typed-array-search",
  "js.object.typed-array-fill",
  "js.object.typed-array-out-of-bounds",
  "js.object.typed-array-read-number",
  "js.object.typed-array-write-number",
  "js.object.typed-array-read-length",
  "js.object.typed-array-held-length",
  "js.object.typed-array-held-elements",
  "js.object.typed-array-held-read",
  "js.object.typed-array-held-write",
  "js.object.steady-length",
  "js.object.steady-elements",
  "js.object.steady-number",
  "js.object.typed-array-set-converted",
  "js.object.uint8-array-decoded-length",
  "js.object.uint8-array-decode",
  "js.object.uint8-array-encode",
  "js.object.create-shared-array-buffer",
  "js.object.transfer-array-buffer",
  "js.object.create-resizable-array-buffer",
  "js.object.require-resizable-array-buffer",
  "js.object.resize-array-buffer",
  "js.object.view-tracks-length",
  "js.object.view-fixed-length",
  "js.object.create-growable-shared-array-buffer",
  "js.object.grow-shared-array-buffer",
  "js.object.shared-buffer-name",
  "js.object.shared-buffer-named",
  "js.object.shared-element-replace",
  "js.object.shared-element-wait",
  "js.object.shared-element-notify",
  "js.object.shared-waiter-woken",
  "js.object.shared-waiter-leave",
  "js.object.shared-mail",
  "js.object.shared-mail-wait",
  "js.object.ask-threads",
  "js.object.buffer-slice-immutable",
  "js.object.buffer-is-immutable",
  "js.object.create-error",
  "js.object.create-raised-error",
  "js.object.error-to-string",
  "js.object.init-function",
  "js.object.inherits",
  "js.object.function-inherits",
  "js.object.same-value",
  "js.object.get-prototype-of",
  "js.object.set-prototype-link",
  "js.object.link-function-prototype",
  "js.object.link-constructor-heritage",
  "js.object.descriptor-define",
  "js.object.define-element-data",
  "js.object.reflect-array-length",
  "js.object.descriptors-define",
  "js.object.own-descriptor",
  "js.object.own-names",
  "js.object.own-enumerable-names",
  "js.object.own-symbols",
  "js.object.own-keys",
  "js.object.try-own-values",
  "js.object.try-own-entries",
  "js.object.try-copy-own",
  "js.object.try-assign-own",
  "js.object.number-exponential-shortest",
  "js.object.number-locale-text",
  "js.object.call-getter",
  "js.object.set-regexp-input",
  "js.object.is-extensible",
  "js.object.prevent-extensions",
  "js.object.set-integrity",
  "js.object.test-integrity",
  "js.object.intrinsic",
  "js.object.has-own",
  "js.object.create-wrapper",
  "js.object.wrapper-data",
  "js.object.number-format-exact",
  "js.object.has-source-closure-layout",
  "js.object.is-constructor",
  "js.object.string-index-of",
  "js.object.string-index-of-unit",
  "js.object.string-primitive-index",
  "js.object.try-ascii-token-region",
  "js.object.scan-ascii-terminator",
  "js.object.advance-ascii-prefix",
  "js.object.ascii-switch-exit",
  "js.object.scan-ascii-word",
  "js.object.try-ascii-word-entry",
  "js.object.try-scanner-lookahead",
  "js.object.try-ascii-radix-reduction",
  "js.object.scan-proven-trivia",
  "js.object.init-ascii-method",
  "js.object.init-source-function",
  "js.object.has-source-text",
  "js.object.source-text",
  "js.object.built-in-name",
  "js.object.string-split",
  "js.object.regexp-split",
  "js.object.string-char-code-at",
  "js.object.string-is-flat",
  "js.object.string-flatten",
  "js.object.flat-string-unit",
  "js.object.string-last-index-of",
  "js.object.string-substring",
  "js.object.string-starts-with",
  "js.object.string-ends-with",
  "js.object.string-repeat",
  "js.object.string-to-lower",
  "js.object.string-to-upper",
  "js.object.string-trim",
  "js.object.string-trim-start",
  "js.object.string-trim-end",
  "js.object.string-escape-quote",
  "js.object.delete",
  "js.object.string-buffer",
  "js.object.string-buffer-put",
  "js.object.for-in-keys",
  "js.object.try-sum-integers",
  "js.object.try-count-truthy",
  "js.object.try-joined-key-length",
  "js.object.try-joined-keys",
  "js.object.key-list-create",
  "js.object.key-list-push",
  "js.object.key-list-length",
  "js.object.key-list-get",
  "js.object.create-array",
  ...ARRAY_LITERALS,
  "js.object.create-range-error",
  "js.object.unheld",
  "js.object.finds-built-in",
  "js.object.built-ins",
  "js.object.built-in-keys",
  "js.object.built-in-link",
  "js.object.freeze-built-ins",
  "js.object.harden-mark",
  "js.object.may-override",
  "js.object.create-regexp",
  "js.object.shared-regexp",
  "js.object.construct-regexp",
  "js.object.is-regexp",
  "js.object.regexp-global",
  "js.object.regexp-match",
  "js.object.can-skip-literal-regexp-replace",
  "js.object.try-regexp-test",
  "js.object.plain-regexp-test",
  "js.object.own-regexp-method",
  "js.object.regexp-start",
  "js.object.try-regexp-line-terminator-range",
  "js.object.regexp-exec",
  "js.object.regexp-replace",
  "js.object.parse-int",
  "js.object.json-parse",
  "js.object.json-record",
  "js.object.function-define-data",
  "js.object.json-quote",
  "js.object.json-plain-text",
  "js.object.create-raw-json",
  "js.object.parse-float",
  "js.object.escape",
  "js.object.unescape",
  "js.object.string-normalize",
  "js.object.encode-uri",
  "js.object.encode-uri-component",
  "js.object.decode-uri",
  "js.object.decode-uri-component",
  "js.object.bigint-from-string",
  "js.object.bigint-from-number",
  "js.object.bigint-to-string",
  "js.object.bigint-arithmetic",
  "js.object.bigint-compare",
  "js.object.bigint-compare-number",
  "js.object.is-bigint",
  "js.object.symbol-create",
  "js.object.symbol-for",
  "js.object.symbol-key-for",
  "js.object.sum-precise-new",
  "js.object.sum-precise-add",
  "js.object.sum-precise-result",
  "js.object.join-enter",
  "js.object.join-leave",
  "js.object.iterates-by-indices",
  "js.object.keeps-array-iterator",
  "js.object.symbol-description",
  "js.object.is-symbol",
  "js.object.create-collection",
  "js.object.collection-find",
  "js.object.collection-next",
  "js.object.collection-after",
  "js.object.collection-entry",
  "js.object.collection-put",
  "js.object.collection-remove",
  "js.object.collection-clear",
  "js.object.generator-resume",
  "js.object.generator-done",
  "js.object.generator-delegated",
  "js.object.generator-awaited",
  "js.object.create-async-generator",
  "js.object.async-generator-record",
  "js.object.create-array-iterator",
  "js.object.create-map-iterator",
  "js.object.create-set-iterator",
  "js.object.create-string-iterator",
  "js.object.create-regexp-string-iterator",
  "js.object.create-iterator-helper",
  "js.object.create-iterator-wrapper",
  "js.object.iterator-object",
  "js.object.iterator-index",
  "js.object.iterator-kind",
  "js.object.iterator-advance",
  "js.object.create-disposable-stack",
  "js.object.create-async-disposable-stack",
  "js.object.disposable-stack-disposed",
  "js.object.disposable-stack-capability",
  "js.object.disposable-stack-take",
  "js.object.dispose-capability-resources",
  "js.object.dispose-capability-push",
  "js.object.is-proxy",
  "js.object.proxy-create",
  "js.object.proxy-target",
  "js.object.proxy-handler",
  "js.object.create-linked",
  "js.object.proxy-link",
  "js.object.closes-cycle",
  "js.object.link-proxy",
  "js.object.proxy-callable",
  "js.object.proxy-revoke",
  "js.object.create-promise",
  "js.object.promise-state",
  "js.object.promise-result",
  "js.object.promise-settle",
  "js.object.promise-react",
  "js.object.promise-claim",
  "js.object.promise-record-set",
  "js.object.enqueue-job",
  "js.object.take-jobs",
  "js.object.agent-waiters",
  "js.object.rejection-watcher",
  "js.object.async-context",
  "js.object.descriptor-fields",
  "js.object.private-elements-find",
  "js.object.private-elements-add",
  "js.object.private-field-find",
  "js.object.private-field-add",
  "js.object.private-field-read",
  "js.object.private-field-write",
  "js.object.regexp-adopt-matcher",
  "js.object.regexp-recompiles",
  "js.object.regexp-disown",
  "js.object.bind-export",
  "js.object.is-export",
  "js.object.math-random",
  "js.object.clock-now",
  "js.object.agent-now",
  "js.object.agent-wait",
  "js.object.agent-rest",
  "js.object.page-exchange",
  "js.object.intl",
  "js.object.engine",
  "js.object.codec",
  "js.object.component-invoke",
  "js.object.host-random",
  "js.object.text-address",
  "js.object.text-from-mailbox",
  "js.object.text-to-mailbox",
  "js.object.host-flush",
  "js.object.host-exit",
  "js.object.host-status",
] as const);
export type OrdinaryObjectRuntimeFeature = (typeof OBJECT_FEATURES)[number] | SystemContract;
export const ORDINARY_OBJECT_RUNTIME_FEATURES: readonly OrdinaryObjectRuntimeFeature[] = Object.freeze([
  ...OBJECT_FEATURES,
  ...SYSTEM_CONTRACTS,
]);
/**
 * (#7574, #7710, #8005) The realm's own-key lists, each a fresh realm array of an object's own keys, by the contract
 * that makes it: the built-in that calls it and the keys it lists: every string key or (#8644) every Symbol key
 * (GetOwnPropertyKeys), the enumerable string keys (EnumerableOwnProperties, key), or every key ([[OwnPropertyKeys]]).
 */
export const OWN_KEY_LISTS = Object.freeze({
  "js.object.own-names": { owner: "Object", method: "getOwnPropertyNames", keys: "strings" },
  "js.object.own-enumerable-names": { owner: "Object", method: "keys", keys: "enumerable-strings" },
  "js.object.own-symbols": { owner: "Object", method: "getOwnPropertySymbols", keys: "symbols" },
  "js.object.own-keys": { owner: "Reflect", method: "ownKeys", keys: "all" },
} as const satisfies Readonly<
  Partial<
    Record<
      OrdinaryObjectRuntimeFeature,
      { owner: "Object" | "Reflect"; method: string; keys: "strings" | "enumerable-strings" | "symbols" | "all" }
    >
  >
>);
export type OwnKeyListContract = keyof typeof OWN_KEY_LISTS;
export const OWN_KEY_LIST_CONTRACTS = Object.keys(OWN_KEY_LISTS) as readonly OwnKeyListContract[];
/** (#8644) The lists a built-in's non-enumerable keys belong to: the realm must hold every key of the object they read. */
export const WHOLE_KEY_LIST_CONTRACTS: readonly string[] = OWN_KEY_LIST_CONTRACTS.filter(
  (contract) => OWN_KEY_LISTS[contract].keys !== "enumerable-strings",
);
/**
 * (#9011) The operations that list the names of an object: the lists they are part of, and (#9369) the define of the
 * properties an object describes.
 */
export const STRING_KEY_LISTS: readonly string[] = [
  ...OWN_KEY_LIST_CONTRACTS.filter((contract) => OWN_KEY_LISTS[contract].keys !== "symbols"),
  "js.object.descriptors-define",
];
/** The own-key list `owner.method` answers, if it answers one. */
export const ownKeyListOf = (owner: "Object" | "Reflect", method: string | undefined): OwnKeyListContract | undefined =>
  OWN_KEY_LIST_CONTRACTS.find(
    (contract) => OWN_KEY_LISTS[contract].owner === owner && OWN_KEY_LISTS[contract].method === method,
  );
const OBJECT_PROVIDER_IDS = Object.freeze([
  "native.js.object.create-default",
  "native.js.object.create-arguments",
  "native.js.object.bind-argument",
  "native.js.object.read-parameter",
  "native.js.object.write-parameter",
  "native.js.object.create-null",
  "native.js.object.create-with-prototype",
  "native.js.object.define-data",
  "native.js.object.define-accessor",
  "native.js.object.define-attributes",
  "native.js.object.well-known-symbol",
  "native.js.object.get",
  "native.js.object.data-property",
  "native.js.object.get-index",
  "native.js.object.has-index",
  "native.js.object.set-index",
  "native.js.object.create-index",
  "native.js.object.delete-index",
  "native.js.object.key-path-unresolved",
  "native.js.object.try-array-push-one",
  "native.js.object.try-array-pop",
  "native.js.object.try-array-shift",
  "native.js.object.try-array-unshift-one",
  "native.js.object.try-append-range",
  "native.js.object.dense-elements",
  "native.js.object.dense-length",
  "native.js.object.dense-unit",
  "native.js.object.dense-number",
  "native.js.object.dense-element",
  "native.js.object.try-array-tail-read",
  "native.js.object.try-array-backward-mask-scan",
  "native.js.object.try-scope-scan-guard",
  "native.js.object.try-element-field-read",
  "native.js.object.try-read-string-prototype-data",
  "native.js.object.try-cursor-slice-advance",
  "native.js.object.try-read-function-prototype-data",
  "native.js.object.try-read-collection-method",
  "native.js.object.try-read-symbol-method",
  "native.js.object.keep-key-hash",
  "native.js.object.try-array-has-own",
  "native.js.object.try-read-own-data",
  "native.js.object.try-read-fixed-data",
  "native.js.object.try-read-array-test",
  "native.js.object.try-write-own-data",
  "native.js.object.try-copy-own-data",
  "native.js.object.try-copy-four-own-data",
  "native.js.object.try-replace-data-pair",
  "native.js.object.has",
  "native.js.object.global-binding-object",
  "native.js.object.create-realm",
  "native.js.object.create-type-error",
  "native.js.object.set",
  "native.js.object.set-primitive",
  "native.js.object.try-initialize-fresh",
  "native.js.object.try-initialize-fresh-three",
  "native.js.object.has-brand",
  "native.js.object.is-ordinary-carrier",
  "native.js.object.create-date",
  "native.js.object.date-time",
  "native.js.object.set-date-time",
  "native.js.object.date-utc",
  "native.js.object.date-component",
  "native.js.object.date-to-string",
  "native.js.object.date-part-text",
  "native.js.object.date-locale-text",
  "native.js.object.date-parse",
  "native.js.object.date-iso-string",
  "native.js.object.to-index",
  "native.js.object.create-array-buffer",
  "native.js.object.create-data-view",
  "native.js.object.data-view-length",
  "native.js.object.data-view-get",
  "native.js.object.data-view-set",
  "native.js.object.data-view-get-bigint",
  "native.js.object.data-view-set-bigint",
  "native.js.object.buffer-slice-length",
  "native.js.object.buffer-slice-copy",
  "native.js.object.detach-array-buffer",
  "native.js.object.create-typed-array",
  "native.js.object.create-typed-array-view",
  "native.js.object.typed-array-length",
  "native.js.object.typed-array-set",
  "native.js.object.typed-array-key",
  "native.js.object.typed-array-tag",
  "native.js.object.typed-array-count",
  "native.js.object.typed-array-element",
  "native.js.object.typed-array-buffer",
  "native.js.object.typed-array-byte-offset",
  "native.js.object.typed-array-copy",
  "native.js.object.typed-array-search",
  "native.js.object.typed-array-fill",
  "native.js.object.typed-array-out-of-bounds",
  "native.js.object.typed-array-read-number",
  "native.js.object.typed-array-write-number",
  "native.js.object.typed-array-read-length",
  "native.js.object.typed-array-held-length",
  "native.js.object.typed-array-held-elements",
  "native.js.object.typed-array-held-read",
  "native.js.object.typed-array-held-write",
  "native.js.object.steady-length",
  "native.js.object.steady-elements",
  "native.js.object.steady-number",
  "native.js.object.typed-array-set-converted",
  "native.js.object.uint8-array-decoded-length",
  "native.js.object.uint8-array-decode",
  "native.js.object.uint8-array-encode",
  "native.js.object.create-shared-array-buffer",
  "native.js.object.transfer-array-buffer",
  "native.js.object.create-resizable-array-buffer",
  "native.js.object.require-resizable-array-buffer",
  "native.js.object.resize-array-buffer",
  "native.js.object.view-tracks-length",
  "native.js.object.view-fixed-length",
  "native.js.object.create-growable-shared-array-buffer",
  "native.js.object.grow-shared-array-buffer",
  "native.js.object.shared-buffer-name",
  "native.js.object.shared-buffer-named",
  "native.js.object.shared-element-replace",
  "native.js.object.shared-element-wait",
  "native.js.object.shared-element-notify",
  "native.js.object.shared-waiter-woken",
  "native.js.object.shared-waiter-leave",
  "native.js.object.shared-mail",
  "native.js.object.shared-mail-wait",
  "native.js.object.ask-threads",
  "native.js.object.buffer-slice-immutable",
  "native.js.object.buffer-is-immutable",
  "native.js.object.create-error",
  "native.js.object.create-raised-error",
  "native.js.object.error-to-string",
  "native.js.object.init-function",
  "native.js.object.inherits",
  "native.js.object.function-inherits",
  "native.js.object.same-value",
  "native.js.object.get-prototype-of",
  "native.js.object.set-prototype-link",
  "native.js.object.link-function-prototype",
  "native.js.object.link-constructor-heritage",
  "native.js.object.descriptor-define",
  "native.js.object.define-element-data",
  "native.js.object.reflect-array-length",
  "native.js.object.descriptors-define",
  "native.js.object.own-descriptor",
  "native.js.object.own-names",
  "native.js.object.own-enumerable-names",
  "native.js.object.own-symbols",
  "native.js.object.own-keys",
  "native.js.object.try-own-values",
  "native.js.object.try-own-entries",
  "native.js.object.try-copy-own",
  "native.js.object.try-assign-own",
  "native.js.object.number-exponential-shortest",
  "native.js.object.number-locale-text",
  "native.js.object.call-getter",
  "native.js.object.set-regexp-input",
  "native.js.object.is-extensible",
  "native.js.object.prevent-extensions",
  "native.js.object.set-integrity",
  "native.js.object.test-integrity",
  "native.js.object.intrinsic",
  "native.js.object.has-own",
  "native.js.object.create-wrapper",
  "native.js.object.wrapper-data",
  "native.js.object.number-format-exact",
  "native.js.object.has-source-closure-layout",
  "native.js.object.is-constructor",
  "native.js.object.string-index-of",
  "native.js.object.string-index-of-unit",
  "native.js.object.string-primitive-index",
  "native.js.object.try-ascii-token-region",
  "native.js.object.scan-ascii-terminator",
  "native.js.object.advance-ascii-prefix",
  "native.js.object.ascii-switch-exit",
  "native.js.object.scan-ascii-word",
  "native.js.object.try-ascii-word-entry",
  "native.js.object.try-scanner-lookahead",
  "native.js.object.try-ascii-radix-reduction",
  "native.js.object.scan-proven-trivia",
  "native.js.object.init-ascii-method",
  "native.js.object.init-source-function",
  "native.js.object.has-source-text",
  "native.js.object.source-text",
  "native.js.object.built-in-name",
  "native.js.object.string-split",
  "native.js.object.regexp-split",
  "native.js.object.string-char-code-at",
  "native.js.object.string-is-flat",
  "native.js.object.string-flatten",
  "native.js.object.flat-string-unit",
  "native.js.object.string-last-index-of",
  "native.js.object.string-substring",
  "native.js.object.string-starts-with",
  "native.js.object.string-ends-with",
  "native.js.object.string-repeat",
  "native.js.object.string-to-lower",
  "native.js.object.string-to-upper",
  "native.js.object.string-trim",
  "native.js.object.string-trim-start",
  "native.js.object.string-trim-end",
  "native.js.object.string-escape-quote",
  "native.js.object.delete",
  "native.js.object.string-buffer",
  "native.js.object.string-buffer-put",
  "native.js.object.for-in-keys",
  "native.js.object.try-sum-integers",
  "native.js.object.try-count-truthy",
  "native.js.object.try-joined-key-length",
  "native.js.object.try-joined-keys",
  "native.js.object.key-list-create",
  "native.js.object.key-list-push",
  "native.js.object.key-list-length",
  "native.js.object.key-list-get",
  "native.js.object.create-array",
  ...ARRAY_LITERALS.map((name) => `native.${name}` as const),
  "native.js.object.create-range-error",
  "native.js.object.unheld",
  "native.js.object.finds-built-in",
  "native.js.object.built-ins",
  "native.js.object.built-in-keys",
  "native.js.object.built-in-link",
  "native.js.object.freeze-built-ins",
  "native.js.object.harden-mark",
  "native.js.object.may-override",
  "native.js.object.create-regexp",
  "native.js.object.shared-regexp",
  "native.js.object.construct-regexp",
  "native.js.object.is-regexp",
  "native.js.object.regexp-global",
  "native.js.object.regexp-match",
  "native.js.object.can-skip-literal-regexp-replace",
  "native.js.object.try-regexp-test",
  "native.js.object.plain-regexp-test",
  "native.js.object.own-regexp-method",
  "native.js.object.regexp-start",
  "native.js.object.try-regexp-line-terminator-range",
  "native.js.object.regexp-exec",
  "native.js.object.regexp-replace",
  "native.js.object.parse-int",
  "native.js.object.json-parse",
  "native.js.object.json-record",
  "native.js.object.function-define-data",
  "native.js.object.json-quote",
  "native.js.object.json-plain-text",
  "native.js.object.create-raw-json",
  "native.js.object.parse-float",
  "native.js.object.escape",
  "native.js.object.unescape",
  "native.js.object.string-normalize",
  "native.js.object.encode-uri",
  "native.js.object.encode-uri-component",
  "native.js.object.decode-uri",
  "native.js.object.decode-uri-component",
  "native.js.object.bigint-from-string",
  "native.js.object.bigint-from-number",
  "native.js.object.bigint-to-string",
  "native.js.object.bigint-arithmetic",
  "native.js.object.bigint-compare",
  "native.js.object.bigint-compare-number",
  "native.js.object.is-bigint",
  "native.js.object.symbol-create",
  "native.js.object.symbol-for",
  "native.js.object.symbol-key-for",
  "native.js.object.sum-precise-new",
  "native.js.object.sum-precise-add",
  "native.js.object.sum-precise-result",
  "native.js.object.join-enter",
  "native.js.object.join-leave",
  "native.js.object.iterates-by-indices",
  "native.js.object.keeps-array-iterator",
  "native.js.object.symbol-description",
  "native.js.object.is-symbol",
  "native.js.object.create-collection",
  "native.js.object.collection-find",
  "native.js.object.collection-next",
  "native.js.object.collection-after",
  "native.js.object.collection-entry",
  "native.js.object.collection-put",
  "native.js.object.collection-remove",
  "native.js.object.collection-clear",
  "native.js.object.generator-resume",
  "native.js.object.generator-done",
  "native.js.object.generator-delegated",
  "native.js.object.generator-awaited",
  "native.js.object.create-async-generator",
  "native.js.object.async-generator-record",
  "native.js.object.create-array-iterator",
  "native.js.object.create-map-iterator",
  "native.js.object.create-set-iterator",
  "native.js.object.create-string-iterator",
  "native.js.object.create-regexp-string-iterator",
  "native.js.object.create-iterator-helper",
  "native.js.object.create-iterator-wrapper",
  "native.js.object.iterator-object",
  "native.js.object.iterator-index",
  "native.js.object.iterator-kind",
  "native.js.object.iterator-advance",
  "native.js.object.create-disposable-stack",
  "native.js.object.create-async-disposable-stack",
  "native.js.object.disposable-stack-disposed",
  "native.js.object.disposable-stack-capability",
  "native.js.object.disposable-stack-take",
  "native.js.object.dispose-capability-resources",
  "native.js.object.dispose-capability-push",
  "native.js.object.is-proxy",
  "native.js.object.proxy-create",
  "native.js.object.proxy-target",
  "native.js.object.proxy-handler",
  "native.js.object.create-linked",
  "native.js.object.proxy-link",
  "native.js.object.closes-cycle",
  "native.js.object.link-proxy",
  "native.js.object.proxy-callable",
  "native.js.object.proxy-revoke",
  "native.js.object.create-promise",
  "native.js.object.promise-state",
  "native.js.object.promise-result",
  "native.js.object.promise-settle",
  "native.js.object.promise-react",
  "native.js.object.promise-claim",
  "native.js.object.promise-record-set",
  "native.js.object.enqueue-job",
  "native.js.object.take-jobs",
  "native.js.object.agent-waiters",
  "native.js.object.rejection-watcher",
  "native.js.object.async-context",
  "native.js.object.descriptor-fields",
  "native.js.object.private-elements-find",
  "native.js.object.private-elements-add",
  "native.js.object.private-field-find",
  "native.js.object.private-field-add",
  "native.js.object.private-field-read",
  "native.js.object.private-field-write",
  "native.js.object.regexp-adopt-matcher",
  "native.js.object.regexp-recompiles",
  "native.js.object.regexp-disown",
  "native.js.object.bind-export",
  "native.js.object.is-export",
  "native.js.object.math-random",
  "native.js.object.clock-now",
  "native.js.object.agent-now",
  "native.js.object.agent-wait",
  "native.js.object.agent-rest",
  "native.js.object.page-exchange",
  "native.js.object.intl",
  "native.js.object.engine",
  "native.js.object.codec",
  "native.js.object.component-invoke",
  "native.js.object.host-random",
  "native.js.object.text-address",
  "native.js.object.text-from-mailbox",
  "native.js.object.text-to-mailbox",
  "native.js.object.host-flush",
  "native.js.object.host-exit",
  "native.js.object.host-status",
] as const);
export type OrdinaryObjectRuntimeProviderId = (typeof OBJECT_PROVIDER_IDS)[number] | `native.${SystemContract}`;
export const ORDINARY_OBJECT_RUNTIME_PROVIDER_IDS: readonly OrdinaryObjectRuntimeProviderId[] = Object.freeze([
  ...OBJECT_PROVIDER_IDS,
  ...SYSTEM_CONTRACTS.map((contract) => `native.${contract}` as const),
]);

/** The two existing numeric remainder recipes; not an open symbol family. */
export const NUMBER_REMAINDER_RUNTIME_FEATURES = Object.freeze([
  "js.number.remainder",
  "js.number.remainder.early-magnitude",
] as const);
export type NumberRemainderRuntimeFeature = (typeof NUMBER_REMAINDER_RUNTIME_FEATURES)[number];
export const NUMBER_REMAINDER_RUNTIME_PROVIDER_IDS = Object.freeze([
  "backend.js.number.remainder",
  "backend.js.number.remainder.early-magnitude",
] as const);
export type NumberRemainderRuntimeProviderId = (typeof NUMBER_REMAINDER_RUNTIME_PROVIDER_IDS)[number];

/** (#7106) The one `Number(v)` conversion provider: host-free, built from legacy's emitter. */
export const NUMBER_CONVERSION_RUNTIME_PROVIDER_IDS = Object.freeze(["native.js.number.from-value"] as const);
export type NumberConversionRuntimeProviderId = (typeof NUMBER_CONVERSION_RUNTIME_PROVIDER_IDS)[number];

export type RuntimeProviderId =
  | MathRuntimeProviderId
  | NumericCoercionRuntimeProviderId
  | NumberBoundaryRuntimeProviderId
  | BooleanBoundaryRuntimeProviderId
  | ExternBoundaryRuntimeProviderId
  | DynamicValueRuntimeProviderId
  | GeneratorNumberBoxRuntimeProviderId
  | StringCompareRuntimeProviderId
  | StringEqRuntimeProviderId
  | StringLenRuntimeProviderId
  | StringConcatRuntimeProviderId
  | StringCharCodeAtRuntimeProviderId
  | StringConcatManyRuntimeProviderId
  | StringConstRuntimeProviderId
  | HostCallbackWrapRuntimeProviderId
  | FunctionPrototypeCallRuntimeProviderId
  | ReferenceErrorRuntimeProviderId
  | NativeAsyncCallableRuntimeProviderId
  | OrdinaryObjectRuntimeProviderId
  | NumberRemainderRuntimeProviderId
  | NumberConversionRuntimeProviderId
  | VectorCallableRuntimeProviderId
  | AsyncRuntimeProviderId;

export type RuntimeProviderImplementation =
  | {
      /** Authenticated standalone constant projection; never a callable or frame service. */
      readonly kind: "standalone-clock-zero";
    }
  | {
      readonly kind: "backend-op";
      readonly opcode: IrIntrinsicBackendOp;
    }
  | {
      readonly kind: "backend-sequence";
      readonly sequence: IrIntrinsicBackendSequence;
    }
  | {
      readonly kind: "backend-composite";
      readonly operation: IrIntrinsicBackendComposite;
    }
  | {
      readonly kind: "self-hosted";
      /** Concrete ABI spelling, deliberately below the semantic feature. */
      readonly symbol: string;
    }
  | {
      /** The provider closes over one or more declared host capabilities. */
      readonly kind: "host-capability";
    }
  | {
      /**
       * (#3526 F1-S1) A synchronous callable answered by one exact central
       * host capability. Lowering derives the canonical physical
       * `irImportFuncRef` from that record — the semantic identity stays the
       * versioned `IntrinsicId`, the physical target stays the existing import
       * so legacy consumers and import order do not drift.
       *
       * (#3526 F2-S2) Typed on the FUNC half of the capability id union: a
       * global capability (`string.const`) has no callable spelling, so
       * naming one here is a compile error, not a lowering-time surprise.
       * `#indexProviders` carries the runtime twin of this narrowing.
       */
      readonly kind: "host-callable";
      readonly capability: RuntimeHostCapabilityFuncId;
    }
  | {
      /**
       * (#3526 F1-S1) A synchronous callable answered by one exact runtime
       * symbol, lowered through the canonical `irRuntimeFuncRef`.
       */
      readonly kind: "runtime-callable";
      readonly symbol: string;
    }
  | {
      /**
       * (#3526 F2-S6) A synchronous callable answered by one host capability
       * FAMILY — a set of imports differing only in arity, whose physical
       * field the capability record derives from the operand count.
       *
       * Typed on the FAMILY half of the capability id union, so a plain func
       * id here is a compile error and a family id in `host-callable` is one
       * too. Deliberately NOT admitted into
       * {@link IntrinsicRuntimeProviderImplementation}: a family row answers a
       * free-form intrinsic SYMBOL, never a closed `IntrinsicId`, so nothing
       * may map it to a concrete import through the attachment path.
       */
      readonly kind: "host-callable-family";
      readonly capability: RuntimeHostCapabilityFuncFamilyId;
    }
  | {
      /**
       * (#3526 F2-S6) The native twin of the family arm: a set of runtime
       * symbols `symbolPrefix + arity`, bounded by an inclusive arity range.
       *
       * The range is the SINGLE authority for the native helper family's
       * bound — `src/codegen/native-batched-concat.ts` reads it from here
       * rather than keeping its own copy, and the pass's arity ceiling is
       * derived from it rather than being a third copy of the literal.
       */
      readonly kind: "runtime-callable-family";
      readonly symbolPrefix: string;
      readonly arity: { readonly min: number; readonly max: number };
    }
  | {
      /**
       * (#3526 F2-S4) A field read on a Program-ABI support carrier — the
       * first native arm in the catalogue that is not a callable at all.
       *
       * Deliberately SYMBOLIC: the manifest names the ABI *role* (`"string"`)
       * and the field index, and the consumer resolves the role to the
       * registry's carrier type ref at attachment time. It never carries a raw
       * physical type index, because the manifest is frozen BEFORE the carrier's
       * physical layout is planned — a type index in a frozen manifest would be
       * a lie the next lane has to discover.
       */
      readonly kind: "carrier-field";
      readonly carrier: "string";
      readonly fieldIndex: number;
    }
  | {
      /**
       * (#3526 F2-S8) A VALUE answered by one exact central host capability of
       * GLOBAL kind — the catalogue's first non-callable host arm.
       *
       * Typed on the GLOBAL half of the capability id union, the mirror of
       * `host-callable`'s func narrowing: naming a callable capability here is
       * a compile error, and `#indexProviders` carries the runtime twin. The
       * record names the import MODULE and the field SCHEME that derives each
       * literal's field; it can never name a field, because there is one field
       * per literal and the manifest freezes before the literals are known.
       */
      readonly kind: "host-global";
      readonly capability: RuntimeHostCapabilityGlobalId;
    }
  | {
      /**
       * (#3526 F2-S8) The native twin: a VALUE answered by a Program-ABI global
       * ROLE, with no import at all.
       *
       * Symbolic in the same way {@link RuntimeProviderImplementation}'s
       * `carrier-field` arm is: the manifest names the ABI role, and the
       * consumer resolves it to the concrete global at attachment time. It can
       * never carry an index — the manifest is frozen BEFORE
       * `internNativeStringLiteral` allocates one.
       */
      readonly kind: "native-global";
      readonly role: "native-string-literal";
    }
  | {
      /**
       * (#3526 F3-S1) A boundary crossing answered by a module-owned DISPATCHER
       * with no import and no call — the catalogue's first arm that is neither
       * a value nor a callable, but the licence for an emission that does not
       * happen.
       *
       * Deliberately its OWN kind rather than a new `native-managed.service`
       * value, and the reason is measured, not stylistic:
       * `projectRuntimeBackendRequirements` treats EVERY `native-managed` row
       * as a member of the native ASYNC family — it adds `async.native.drive`
       * and `async.native.number-boundary` to the frozen
       * `backendRequirements`, and it throws
       * `invalid-backend-requirement-projection` the moment such a row shares a
       * manifest with a host async provider. A callback row is neither, so
       * riding on that kind would have changed the frozen vector (and thus the
       * async adapter materialization) on exactly the lane this slice must keep
       * byte-identical. This kind is invisible to that projection, the way
       * F2-S8's `native-global` is.
       *
       * Symbolic like `native-global`: it names the dispatcher's ROLE, never a
       * function index — the manifest freezes before
       * `reserveStandaloneDomCallbackDispatch` allocates one.
       */
      readonly kind: "native-dispatch";
      readonly service: "standalone-dom-callback-dispatch";
    }
  | {
      /** Scheduling is supplied by the host Promise job queue, with no import. */
      readonly kind: "host-managed";
      readonly service: "promise-job-queue";
    }
  | {
      /** Promise allocation, reactions, settlement, and queueing stay in WasmGC. */
      readonly kind: "native-managed";
      readonly service: "native-promise-runtime";
    };

export type IntrinsicRuntimeProviderImplementation = Extract<
  RuntimeProviderImplementation,
  {
    readonly kind:
      | "backend-op"
      | "backend-sequence"
      | "backend-composite"
      | "self-hosted"
      | "host-callable"
      | "runtime-callable";
  }
>;

export interface RuntimeProviderDefinition {
  readonly id: RuntimeProviderId;
  readonly feature: RuntimeFeature;
  /** Present for source intrinsics; semantic runtime requirements need no call ABI. */
  readonly signature?: IntrinsicSignature;
  readonly dependencies: readonly RuntimeFeature[];
  readonly hostCapabilities: readonly HostCapabilityId[];
  readonly supportedTargets: readonly RuntimeTarget[];
  readonly supportedBackends: readonly RuntimeBackend[];
  readonly implementation: RuntimeProviderImplementation;
}

/** Semantic-intrinsic lowering view; async providers are consumed by later adapters. */
export type RuntimeProviderPlan = RuntimeProviderDefinition & {
  readonly implementation: IntrinsicRuntimeProviderImplementation;
};

export interface RuntimeProviderComponent {
  readonly features: readonly RuntimeFeature[];
  readonly providers: readonly RuntimeProviderId[];
  readonly cyclic: boolean;
}

export interface FrozenRuntimeManifest {
  readonly policy: FrozenRuntimeManifestPolicy;
  /** (#10868) One use of each intrinsic, the first by file and place: a large program has millions of uses. */
  readonly intrinsicUses: readonly IntrinsicUse[];
  readonly features: readonly RuntimeFeature[];
  readonly providers: readonly RuntimeProviderDefinition[];
  readonly providerComponents: readonly RuntimeProviderComponent[];
  readonly hostCapabilities: readonly HostCapabilityId[];
  /** Exact selected ABI records, in the same canonical capability-ID order. */
  readonly hostCapabilityRecords: readonly RuntimeHostCapabilityRecord[];
  /** Canonical union of concrete backend reservations selected before lowering. */
  readonly backendRequirements: readonly RuntimeBackendRequirement[];
}
