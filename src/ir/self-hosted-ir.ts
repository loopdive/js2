// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The context-free half of the self-hosted stdlib driver (#3141, #3161): parse a builtin written as TypeScript
 * source, lower it to a verified `IrFunction`, attach the providers of its intrinsics, and lower a Math library
 * function for a module that owns its function space. Nothing here reads a `CodegenContext`, so the Prepared path
 * uses it without loading codegen; `codegen/stdlib-selfhost.ts` holds the half that registers the result in one.
 */
import { buildSelfHostedIrBody } from "../frontend/builtins/build-ir.js";
import type { SelfHostedFuncDef } from "../frontend/builtins/contracts.js";
import { VEC_ELEM_SET_PREFIX } from "../shared/contracts/ordinary-helper-names.js";
import type { MathSourceFunction } from "../stdlib/math/index.js";
import type { WasmFunction } from "../wasm/model/module-records.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "./callable-bindings.js";
import type { IrFromAstResolver } from "./from-ast.js";
import { createDerivedIrUnitId, createIrSourceId, type IrSyntheticUnitRole, type IrUnitId } from "./identity.js";
import { prepareIrRuntimeManifest } from "./intrinsic-support.js";
import { lowerIrFunctionToWasm, type IrLowerResolver } from "./lower.js";
import { irVal, type IrFunction, type IrType } from "./nodes.js";
import {
  BOOLEAN_BOUNDARY_POLICY_DISABLED,
  EXTERN_IS_UNDEFINED_POLICY_DISABLED,
  GENERATOR_NUMBER_BOX_POLICY_DISABLED,
  STRING_COMPARE_POLICY_DISABLED,
  STRING_EQ_POLICY_DISABLED,
  STRING_LEN_POLICY_DISABLED,
  STRING_CONCAT_POLICY_DISABLED,
  STRING_CHAR_CODE_AT_POLICY_DISABLED,
  STRING_CONCAT_MANY_POLICY_DISABLED,
  STRING_CONST_POLICY_DISABLED,
  HOST_CALLBACK_WRAP_POLICY_DISABLED,
  NUMBER_BOUNDARY_POLICY_DISABLED,
} from "./runtime-manifest.js";
import { NATIVE_CHARCODEAT_FN } from "./runtime-symbols.js";
import { stringMethodPlan } from "./string-method-surface.js";
import { IR_VEC_ELEM_SET_PREFIX } from "./vector-runtime.js";

const F64: IrType = irVal({ kind: "f64" });

function selfHostedCalleeRef(name: string) {
  return name.startsWith(IR_VEC_ELEM_SET_PREFIX) ||
    name.startsWith(VEC_ELEM_SET_PREFIX) ||
    name === NATIVE_CHARCODEAT_FN
    ? irIntrinsicFuncRef(name)
    : irRuntimeFuncRef(name);
}

/**
 * (#3256) The native-mode string-method decision table the stdlib string
 * sources are allowed to use. Deliberately a SUBSET of integration.ts's
 * `stringMethodPlan` (only the methods the family's sources need), and
 * context-free: every entry bakes only symbolic func names + index reps.
 * Unknown methods return null, which from-ast surfaces as a loud build
 * error — the same scope-guard discipline as the pilot's throwing resolver.
 */
/**
 * The string-method helpers the self-hosted defs lower through: the guarded
 * `charCodeAt` (#3156, materialized on demand by the driver's resolveFunc) and
 * `__str_substring`, which clamps both i32 indices to [0, len]. Every other
 * method keeps its legacy body here.
 */
const SELF_HOST_STRING_HELPERS: ReadonlySet<string> = new Set([NATIVE_CHARCODEAT_FN, "__str_substring"]);

export const NATIVE_STRINGS_FROMAST_RESOLVER: IrFromAstResolver = {
  // (#2955 slices 3/4) The de-polymorphed from-ast arms consult these
  // resolver-owned predicates instead of `nativeStrings()`. This build
  // resolver MUST implement them explicitly: the from-ast reads preserve
  // their legacy resolver-ABSENT defaults, and for `stringIsExternref` that
  // default (host-shaped → pass-through) is the OPPOSITE of what a
  // native-strings build wants — omitting it would let a `(ref $AnyString)`
  // silently flow into an externref-expected position instead of surfacing
  // the loud demote-throw this resolver's scope-guard discipline relies on.
  stringIsExternref(): boolean {
    return false;
  },
  // Native-strings builds own no JS-host imports: no `number_toString`, no
  // f64⇄externref number boundary and no i32⇄externref boolean boundary
  // (#3526 F1-S1/F1-S2 resolve every arm of this adapter's `numberBoundary`
  // and `booleanBoundary` policies to unsupported at manifest preparation,
  // even when an ambient host context has `nativeStrings === false`).
  hasHostNumberToString(): boolean {
    return false;
  },
  // (#2955 slice 5) Native-strings builds iterate strings via the
  // `__str_charAt` counter loop — the plan-absent default is iter-host
  // (`__iterator` host import), which a host-free build must never emit.
  stringForOfPlan(): "char-loop" | "iter-host" {
    return "char-loop";
  },
  stringMethodPlan(method: string, argCount: number) {
    const plan = stringMethodPlan("wasmgc", method, argCount);
    return plan?.helper !== undefined && SELF_HOST_STRING_HELPERS.has(plan.helper) ? plan : null;
  },
};

type SelfHostedIrTemplate = Omit<IrFunction, "unitId">;

interface SelfHostedIrCacheEntry {
  readonly fingerprint: string;
  readonly template: SelfHostedIrTemplate;
}

const SELF_HOSTED_SOURCE_ID = createIrSourceId({
  kind: "synthetic",
  order: 0,
  sourceKey: "@compiler/stdlib-selfhost",
});

/** Stable non-source artifact ID for one self-hosted runtime-support role. */
export function createSelfHostedIrUnitId(role: string): IrUnitId {
  if (role.length === 0) throw new Error("stdlib-selfhost: artifact role must not be empty");
  return createDerivedIrUnitId({
    parentId: SELF_HOSTED_SOURCE_ID,
    role: `stdlib-selfhost:${role}` as IrSyntheticUnitRole,
    ordinal: 0,
  });
}

function selfHostedTemplate(ir: IrFunction): SelfHostedIrTemplate {
  const { unitId: _unitId, ...template } = ir;
  return template;
}

function materializeSelfHostedIr(template: SelfHostedIrTemplate, unitId: IrUnitId): IrFunction {
  return { unitId, ...template };
}

function irTypeContainsContextIndex(type: IrType, seen = new Set<object>()): boolean {
  switch (type.kind) {
    case "val":
      return "typeIdx" in type.val;
    case "object":
      return type.shape.fields.some((field) => irTypeContainsContextIndex(field.type, seen));
    case "vec":
      return irTypeContainsContextIndex(type.elementType, seen);
    case "closure":
    case "callable":
      return (
        type.signature.params.some((param) => irTypeContainsContextIndex(param, seen)) ||
        (type.signature.returnType !== null && irTypeContainsContextIndex(type.signature.returnType, seen))
      );
    case "class": {
      if (seen.has(type.shape)) return false;
      seen.add(type.shape);
      return (
        type.shape.fields.some((field) => irTypeContainsContextIndex(field.type, seen)) ||
        type.shape.methods.some(
          (method) =>
            method.params.some((param) => irTypeContainsContextIndex(param, seen)) ||
            (method.returnType !== null && irTypeContainsContextIndex(method.returnType, seen)),
        ) ||
        type.shape.constructorParams.some((param) => irTypeContainsContextIndex(param, seen)) ||
        (type.shape.parent !== undefined &&
          irTypeContainsContextIndex({ kind: "class", shape: type.shape.parent }, seen))
      );
    }
    case "union":
      return type.members.some((member) => irTypeContainsContextIndex(member, seen));
    case "boxed":
      return irTypeContainsContextIndex(type.inner, seen);
    case "support-ref":
      // Program-qualified support references must never enter the process cache.
      return true;
    case "fnctor":
      // Fnctor shapes are nominal, backend-neutral leaves here. Their
      // reserved layout and constructor target are symbolic bindings rather
      // than module-relative type indices; descending into user payloads
      // would make recursive shapes overflow this self-host memo gate.
      return false;
    case "string":
    case "extern":
    case "dynamic":
      return false;
  }
}

function assertMemoEligible(def: SelfHostedFuncDef, fromAst: IrFromAstResolver | undefined): void {
  if (fromAst !== undefined || def.dialect !== undefined) {
    throw new Error(`stdlib-selfhost: ${def.name} sets memoKey but was built with a ctx-bound resolver`);
  }
  const signatures = [
    ...def.paramTypes,
    ...(def.returnType === null ? [] : [def.returnType]),
    ...[...def.calleeTypes.values()].flatMap((signature) => [
      ...signature.params,
      ...(signature.returnType === null ? [] : [signature.returnType]),
    ]),
  ];
  if (signatures.some((type) => irTypeContainsContextIndex(type))) {
    throw new Error(`stdlib-selfhost: ${def.name} sets memoKey but carries a context-relative type index`);
  }
}

function selfHostedFingerprint(def: SelfHostedFuncDef): string {
  return JSON.stringify({
    name: def.name,
    source: def.source,
    paramTypes: def.paramTypes,
    returnType: def.returnType,
    dialect: def.dialect ?? null,
    callees: [...def.calleeTypes.entries()]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([name, signature]) => ({ name, params: signature.params, returnType: signature.returnType })),
  });
}

/** Process-lifetime cache: memoKey → immutable, identity-free template. */
const irCache = new Map<string, SelfHostedIrCacheEntry>();

/**
 * #3161 — parse a typed self-hosted builtin's TS source and lower it to
 * a verified, optimized `IrFunction`.
 *
 * Memoized ONLY when `def.memoKey` is set (a context-free def — see the
 * field doc). A def carrying ctx-bound `{ typeIdx }` refs leaves memoKey
 * unset and is rebuilt per emission, because a memoized IR would leak a
 * typeIdx that is only meaningful in the registering CodegenContext;
 * `emitSelfHostedFunc`'s funcMap early-return bounds that rebuild to once
 * per compilation.
 *
 * Exported separately from the emit glue so the widened dialect shapes
 * are unit-testable without constructing a CodegenContext (the build
 * stage is a pure function of the def).
 */
export function buildSelfHostedIr(def: SelfHostedFuncDef, unitId: IrUnitId, fromAst?: IrFromAstResolver): IrFunction {
  let fingerprint: string | undefined;
  if (def.memoKey !== undefined) {
    assertMemoEligible(def, fromAst);
    fingerprint = selfHostedFingerprint(def);
    const cached = irCache.get(def.memoKey);
    if (cached) {
      if (cached.fingerprint !== fingerprint) {
        throw new Error(`stdlib-selfhost: memoKey ${JSON.stringify(def.memoKey)} was reused for a different template`);
      }
      return materializeSelfHostedIr(cached.template, unitId);
    }
  }
  const ir = buildSelfHostedIrBody({
    definition: def,
    ownerUnitId: unitId,
    callees: new Map(
      [...def.calleeTypes].map(([name, signature]) => [name, { target: selfHostedCalleeRef(name), signature }]),
    ),
    resolver: fromAst ?? (def.dialect === "native-strings" ? NATIVE_STRINGS_FROMAST_RESOLVER : undefined),
  });
  const template = selfHostedTemplate(ir);
  if (def.memoKey !== undefined) irCache.set(def.memoKey, { fingerprint: fingerprint!, template });
  return materializeSelfHostedIr(template, unitId);
}

const f64Params = (arity: number): IrType[] => Array.from({ length: arity }, () => F64);

/**
 * The typed def of a Math library source function. Every library function is
 * `(f64, ...) -> f64`, so the def carries no context-relative type and its IR
 * is memoized under the function name.
 */
export function mathLibraryDef(fn: MathSourceFunction): SelfHostedFuncDef {
  return {
    name: fn.name,
    source: fn.source,
    paramTypes: f64Params(fn.arity),
    returnType: F64,
    calleeTypes: new Map(
      fn.callees.map((callee) => [callee.name, { params: f64Params(callee.arity), returnType: F64 }]),
    ),
    memoKey: fn.name,
  };
}

/** A def's IR with the providers of its intrinsics attached: what any resolver can lower. */
export function providerAttachedIr(
  def: SelfHostedFuncDef,
  target: "wasi" | "standalone",
  fromAst: IrFromAstResolver | undefined,
): IrFunction {
  const ir = buildSelfHostedIr(def, createSelfHostedIrUnitId(def.name), fromAst);
  const prepared = prepareIrRuntimeManifest({
    functions: [ir],
    sourceFile: `<stdlib:${def.name}>`,
    policy: {
      target,
      backend: "wasmgc",
      // (#3526 F1-S1, F1-S2) Self-hosted stdlib bodies own no JS-host imports,
      // so both number-boundary arms AND the boolean box arm resolve to
      // unsupported HERE — deliberately independent of an ambient host context
      // whose `nativeStrings === false` would otherwise read as host support.
      numberBoundary: NUMBER_BOUNDARY_POLICY_DISABLED,
      booleanBoundary: BOOLEAN_BOUNDARY_POLICY_DISABLED,
      externIsUndefined: EXTERN_IS_UNDEFINED_POLICY_DISABLED,
      generatorNumberBox: GENERATOR_NUMBER_BOX_POLICY_DISABLED,
      stringCompare: STRING_COMPARE_POLICY_DISABLED,
      stringEq: STRING_EQ_POLICY_DISABLED,
      stringLen: STRING_LEN_POLICY_DISABLED,
      stringConcat: STRING_CONCAT_POLICY_DISABLED,
      stringCharCodeAt: STRING_CHAR_CODE_AT_POLICY_DISABLED,
      stringConcatMany: STRING_CONCAT_MANY_POLICY_DISABLED,
      stringConst: STRING_CONST_POLICY_DISABLED,
      hostCallbackWrap: HOST_CALLBACK_WRAP_POLICY_DISABLED,
    },
  });
  return prepared?.functions[0] ?? ir;
}

/**
 * Lower a Math library source function for a module that owns its function
 * space itself: `resolver` names the function's callees there. A pure f64
 * body selects the same providers on every target.
 */
export function lowerMathLibraryFunction(
  fn: MathSourceFunction,
  resolver: IrLowerResolver,
): Pick<WasmFunction, "locals" | "body"> {
  const { locals, body } = lowerIrFunctionToWasm(
    providerAttachedIr(mathLibraryDef(fn), "standalone", undefined),
    resolver,
  ).func;
  return { locals, body };
}
