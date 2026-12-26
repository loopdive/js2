// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { PreparedIrRuntimeManifest } from "./contracts/prepared.js";
export type { PreparedIrRuntimeManifest } from "./contracts/prepared.js";

import {
  irImportFuncRef,
  irIntrinsicFuncRef,
  irRuntimeFuncRef,
  sameIrCallableBinding,
} from "../core/callable-bindings.js";
import { createIrAsyncPlan } from "../analysis/async-plan.js";
import { functionContents } from "../analysis/function-contents.js";
import { isSame, remembered } from "../function-objects/previous-build.js";
import { createPreparedIrAsyncRuntime } from "./async-attachment.js";
import { PLAN_FUNC_KIND, type IrAsyncPlan } from "../core/async-plan.js";
import {
  asPreparedAsyncHostAdapter,
  isPreparedAsyncHostCapabilityId,
  type PreparedAsyncHostCapabilityId,
} from "./async-providers.js";
import {
  resolveRuntimeHostCapabilityFuncFamilyRecord,
  resolveRuntimeHostCapabilityFuncRecord,
  resolveRuntimeHostCapabilityGlobalRecord,
  type RuntimeHostCapabilityFieldScheme,
  type RuntimeHostCapabilityRecord,
  type RuntimeHostCapabilityValueType,
} from "./host-capabilities.js";
import { IR_ASYNC_CLOCK_SNAPSHOT_FN } from "../core/async-callables.js";
import { irRuntimeCallableDeclaration } from "./callable-declarations.js";
import { irNumberRemainderCallableDeclaration } from "./number-remainder-callables.js";
import { irOrdinaryObjectCallableDeclaration } from "./ordinary-object-callables.js";
import {
  assertNativeAsyncCallableDemands,
  assertNativeAsyncRuntimeCallables,
  nativeAsyncCallablePolicyMismatch,
  nativeAsyncProviderMismatch,
  NUMBER_TO_STRING_RUNTIME_FEATURE,
  type IrNativeAsyncCallableDemand,
} from "./native-async-callables.js";
import {
  assertVectorCallableDemands,
  vectorCallablePolicyMismatch,
  type IrVectorCallableDemand,
} from "./vector-callables.js";
import type { IrStringConcatMode } from "../core/string-types.js";
import { intrinsicEffectEvidence } from "../analysis/intrinsics.js";
import { INTRINSIC_DEFINITIONS } from "../core/intrinsics.js";
import type { IntrinsicSignature, IntrinsicSourceLocation } from "../core/intrinsic-contracts.js";
import {
  forEachInstrDeep,
  mapArray,
  mapNestedBuffers,
  type IrInstr,
  type IrInstrIntrinsic,
  type IrIntrinsicProvider,
  type IrValueId,
} from "../core/nodes.js";
import { irTypeEquals, type IrType } from "../core/types.js";
import type { IrFuncRef } from "../core/value-references.js";
import type { PreparedIrFunction as IrFunction } from "./contracts/prepared.js";
export { verifyIrIntrinsicInstruction } from "./intrinsic-verification.js";
import {
  GENERATOR_NUMBER_BOX_RUNTIME_FEATURES,
  STRING_COMPARE_RUNTIME_FEATURES,
  STRING_EQ_RUNTIME_FEATURES,
  STRING_LEN_RUNTIME_FEATURES,
  STRING_CHAR_CODE_AT_RUNTIME_FEATURES,
  STRING_CONCAT_RUNTIME_FEATURES,
  STRING_CONCAT_MANY_RUNTIME_FEATURES,
  STRING_CONST_RUNTIME_FEATURES,
  HOST_CALLBACK_WRAP_RUNTIME_FEATURES,
  FUNCTION_PROTOTYPE_CALL_RUNTIME_FEATURES,
  RuntimeManifestBuilder,
  RuntimeManifestInvariantError,
  projectRuntimeBackendRequirements,
  type RuntimeFeature,
  type RuntimeManifestPolicy,
  type RuntimeProviderDefinition,
  type RuntimeProviderPlan,
  type StringConstRuntimeFeature,
} from "./manifest.js";

/** Project the semantic standalone clock intent without adding a helper call. */
function projectStandaloneAsyncStateInstr(instr: IrInstr): IrInstr {
  const nested = mapNestedBuffers(instr, (buffer) => mapArray(buffer, projectStandaloneAsyncStateInstr));
  if (
    nested.kind !== "call" ||
    nested.target.binding.kind !== "intrinsic" ||
    nested.target.binding.symbol !== IR_ASYNC_CLOCK_SNAPSHOT_FN
  ) {
    return nested;
  }
  if (
    nested.args.length !== 0 ||
    nested.result === null ||
    nested.resultType?.kind !== "val" ||
    nested.resultType.val.kind !== "f64"
  ) {
    throw new Error("standalone async clock snapshot has a malformed semantic call");
  }
  if (Object.hasOwn(nested, "alloc")) {
    throw new Error("standalone async clock snapshot cannot carry allocation metadata");
  }
  return {
    kind: "const",
    value: { kind: "f64", value: 0 },
    result: nested.result,
    resultType: nested.resultType,
    ...(Object.hasOwn(nested, "site") ? { site: nested.site } : {}),
  };
}

function valueTypesOf(fn: IrFunction): ReadonlyMap<IrValueId, IrType> {
  const result = new Map<IrValueId, IrType>();
  for (const param of fn.params) result.set(param.value, param.type);
  for (const value of fn.asyncPlan?.values ?? []) result.set(value.value, value.type);
  for (const block of fn.blocks) {
    for (let index = 0; index < block.blockArgs.length; index++) {
      const type = block.blockArgTypes[index];
      if (type) result.set(block.blockArgs[index]!, type);
    }
    for (const root of block.instrs) {
      forEachInstrDeep(root, (instr) => {
        if (instr.result !== null && instr.resultType) result.set(instr.result, instr.resultType);
      });
    }
  }
  return result;
}

function providerAttachment(
  id: IrInstrIntrinsic["id"],
  provider: RuntimeProviderPlan,
  capabilityRecords: readonly RuntimeHostCapabilityRecord[],
): IrIntrinsicProvider {
  if (provider.implementation.kind === "backend-op") {
    return Object.freeze({ kind: "backend-op", opcode: provider.implementation.opcode });
  }
  if (provider.implementation.kind === "backend-sequence") {
    return Object.freeze({ kind: "backend-sequence", sequence: provider.implementation.sequence });
  }
  if (provider.implementation.kind === "backend-composite") {
    return Object.freeze({ kind: "backend-composite", operation: provider.implementation.operation });
  }
  if (provider.implementation.kind === "host-callable") {
    // The canonical record IS the manifest authority for this ABI; the emitted
    // target stays the exact physical union import so raw consumers and import
    // order are untouched.
    const record = resolveRuntimeHostCapabilityFuncRecord(capabilityRecords, provider.implementation.capability);
    return Object.freeze({ kind: "callable", target: irImportFuncRef(record.module, record.field, record.field) });
  }
  if (provider.implementation.kind === "runtime-callable") {
    return Object.freeze({ kind: "callable", target: irRuntimeFuncRef(provider.implementation.symbol) });
  }
  return Object.freeze({
    kind: "callable",
    // Structural identity remains the semantic ID. The compatibility name is
    // the selected concrete provider spelling used by the existing registry.
    target: irIntrinsicFuncRef(id, provider.implementation.symbol),
  });
}

/** The one generator-boxing feature row; named once so no caller spells it. */
const GENERATOR_NUMBER_BOX_RUNTIME_FEATURE = GENERATOR_NUMBER_BOX_RUNTIME_FEATURES[0];

/**
 * (#3526 F1-S3) The callable the frozen manifest selected for the numeric
 * `gen.setReturn` arm, as the generator seam must bind it.
 *
 * The binding kind is `runtime`, not `import`, and that is a MEASURED
 * constraint rather than a preference: `attachIrGeneratorSupport`'s providers
 * are observed through `resolveAndObserveCallableProvider`, which admits only
 * `runtime` and `intrinsic` references by design. Attaching the host arm's
 * canonical `env.__box_number` import reference instead fails every generator
 * owner with `unexpected-internal-throw` on both host lanes (measured on the
 * grounded tree before this change). So the manifest decides WHICH physical
 * symbol answers the seam — through the central capability record on the host
 * arm, through the union-native runtime symbol on the native arm — and the
 * seam binds that symbol the only way its observation path accepts. The
 * physical target is identical either way, which is why the migration is
 * byte-neutral.
 */
export function preparedGeneratorNumberBoxProvider(
  prepared: PreparedIrRuntimeManifest | undefined,
): IrFuncRef | undefined {
  const provider: RuntimeProviderDefinition | undefined = prepared?.manifest.providers.find(
    (candidate) => candidate.feature === GENERATOR_NUMBER_BOX_RUNTIME_FEATURE,
  );
  if (!provider) return undefined;
  if (provider.implementation.kind === "runtime-callable") {
    return irRuntimeFuncRef(provider.implementation.symbol);
  }
  if (provider.implementation.kind === "host-callable") {
    const record = resolveRuntimeHostCapabilityFuncRecord(
      prepared!.manifest.hostCapabilityRecords,
      provider.implementation.capability,
    );
    return irRuntimeFuncRef(record.field);
  }
  throw new Error(`IR generator number-box provider ${provider.id} is not a callable implementation`);
}

/** The one string-compare feature row; named once so no caller spells it. */
const STRING_COMPARE_RUNTIME_FEATURE = STRING_COMPARE_RUNTIME_FEATURES[0];

/**
 * (#3526 F2-S1) Which arm of the string relational compare seam the frozen
 * manifest selected, or `undefined` when no manifest carries the row.
 *
 * This returns the CLASSIFICATION plus the exact physical spelling the selected
 * authority names — not an `IrFuncRef`. The seam's two arms are materialized by
 * different existing routines (`ctx.funcMap` lookup of the base import on the
 * host arm; `ensureNativeStringHelpers` + `nativeStrHelperHandle` on the native
 * one), so a single callable reference could not carry the decision without
 * moving a registration — and moving one would move import indices, which is
 * exactly what this slice must not do.
 */
export function preparedStringCompareProvider(
  prepared: PreparedIrRuntimeManifest | undefined,
): { readonly arm: "host"; readonly field: string } | { readonly arm: "native"; readonly symbol: string } | undefined {
  const provider: RuntimeProviderDefinition | undefined = prepared?.manifest.providers.find(
    (candidate) => candidate.feature === STRING_COMPARE_RUNTIME_FEATURE,
  );
  if (!provider) return undefined;
  if (provider.implementation.kind === "runtime-callable") {
    return { arm: "native", symbol: provider.implementation.symbol };
  }
  if (provider.implementation.kind === "host-callable") {
    const record = resolveRuntimeHostCapabilityFuncRecord(
      prepared!.manifest.hostCapabilityRecords,
      provider.implementation.capability,
    );
    return { arm: "host", field: record.field };
  }
  throw new Error(`IR string-compare provider ${provider.id} is not a callable implementation`);
}

/** The one string-eq feature row; named once so no caller spells it. */
const STRING_EQ_RUNTIME_FEATURE = STRING_EQ_RUNTIME_FEATURES[0];

/**
 * (#3526 F2-S3) Which arm of the string equality seam the frozen manifest
 * selected, or `undefined` when no manifest carries the row.
 *
 * Like {@link preparedStringCompareProvider} this returns the CLASSIFICATION
 * plus the physical spelling, not an `IrFuncRef` — the two arms are materialized
 * by different existing routines and a single callable reference could not carry
 * the decision without moving a registration.
 *
 * It differs from the compare's twin in ONE way, and the difference is the whole
 * reason F2-S2 had to land first: the host arm returns the record's MODULE as
 * well as its field. `wasm:js-string.equals` is a builtin import, not an `env`
 * one, so `ctx.funcMap` cannot name it unambiguously (it is keyed on the bare
 * field `equals`, which a user function shadows — #1072). The consumer looks it
 * up by import-section position instead, which needs both halves of the name.
 */
export function preparedStringEqProvider(
  prepared: PreparedIrRuntimeManifest | undefined,
):
  | { readonly arm: "host"; readonly module: string; readonly field: string }
  | { readonly arm: "native"; readonly symbol: string }
  | undefined {
  const provider: RuntimeProviderDefinition | undefined = prepared?.manifest.providers.find(
    (candidate) => candidate.feature === STRING_EQ_RUNTIME_FEATURE,
  );
  if (!provider) return undefined;
  if (provider.implementation.kind === "runtime-callable") {
    return { arm: "native", symbol: provider.implementation.symbol };
  }
  if (provider.implementation.kind === "host-callable") {
    const record = resolveRuntimeHostCapabilityFuncRecord(
      prepared!.manifest.hostCapabilityRecords,
      provider.implementation.capability,
    );
    return { arm: "host", module: record.module, field: record.field };
  }
  throw new Error(`IR string-eq provider ${provider.id} is not a callable implementation`);
}

/** The one string-len feature row; named once so no caller spells it. */
const STRING_LEN_RUNTIME_FEATURE = STRING_LEN_RUNTIME_FEATURES[0];

/**
 * (#3526 F2-S4) Which arm of the string length seam the frozen manifest
 * selected, or `undefined` when no manifest carries the row.
 *
 * Third in the family-2 series and the first whose native arm is not a callable
 * at all: it returns the ABI **role** and field index the `carrier-field`
 * provider names, and the consumer resolves the role to the Program-ABI string
 * carrier's type ref. It deliberately does NOT return a physical type index —
 * the manifest is frozen before the carrier's layout is planned.
 *
 * The host arm carries the record's MODULE as well as its field, for the same
 * reason {@link preparedStringEqProvider} does: `wasm:js-string.length` is a
 * builtin, so locating it needs both halves of the name.
 */
export function preparedStringLenProvider(
  prepared: PreparedIrRuntimeManifest | undefined,
):
  | { readonly arm: "host"; readonly module: string; readonly field: string }
  | { readonly arm: "native"; readonly carrier: "string"; readonly fieldIndex: number }
  | undefined {
  const provider: RuntimeProviderDefinition | undefined = prepared?.manifest.providers.find(
    (candidate) => candidate.feature === STRING_LEN_RUNTIME_FEATURE,
  );
  if (!provider) return undefined;
  if (provider.implementation.kind === "carrier-field") {
    return { arm: "native", carrier: provider.implementation.carrier, fieldIndex: provider.implementation.fieldIndex };
  }
  if (provider.implementation.kind === "host-callable") {
    const record = resolveRuntimeHostCapabilityFuncRecord(
      prepared!.manifest.hostCapabilityRecords,
      provider.implementation.capability,
    );
    return { arm: "host", module: record.module, field: record.field };
  }
  throw new Error(`IR string-len provider ${provider.id} is not a length implementation`);
}

/** The two string-concat feature rows, one per mode; named once so no caller spells them. */
const STRING_CONCAT_RUNTIME_FEATURE = STRING_CONCAT_RUNTIME_FEATURES[0];
const STRING_CONCAT_OWNED_RUNTIME_FEATURE = STRING_CONCAT_RUNTIME_FEATURES[1];

/** The frozen feature row a concat instruction of `mode` answers to. */
function stringConcatFeatureFor(mode: IrStringConcatMode): string {
  return mode === "owned-append" ? STRING_CONCAT_OWNED_RUNTIME_FEATURE : STRING_CONCAT_RUNTIME_FEATURE;
}

/**
 * (#3526 F2-S5) Which arm of the string concatenation seam the frozen manifest
 * selected for `mode`, or `undefined` when no manifest carries that row.
 *
 * The family's fourth twin, and the first that takes a second argument: the
 * policy chose the AUTHORITY, and the instruction's `concatMode` chooses which
 * of the two helpers on that authority answers. On the host lane both modes
 * resolve to the SAME `wasm:js-string.concat` record — `wasm:js-string` has no
 * owned append builtin — and the two feature rows say so explicitly rather than
 * leaving the collapse implicit at the call site.
 *
 * Like {@link preparedStringEqProvider} the host arm returns the record's
 * MODULE as well as its field: `concat` is a builtin import, so `ctx.funcMap`
 * cannot name it unambiguously (it is keyed on the bare field, which a
 * same-named user function shadows — #1072), and the consumer locates it by
 * import-section position instead.
 */
export function preparedStringConcatProvider(
  prepared: PreparedIrRuntimeManifest | undefined,
  mode: IrStringConcatMode,
):
  | { readonly arm: "host"; readonly module: string; readonly field: string }
  | { readonly arm: "native"; readonly symbol: string }
  | undefined {
  const feature = stringConcatFeatureFor(mode);
  const provider: RuntimeProviderDefinition | undefined = prepared?.manifest.providers.find(
    (candidate) => candidate.feature === feature,
  );
  if (!provider) return undefined;
  if (provider.implementation.kind === "runtime-callable") {
    return { arm: "native", symbol: provider.implementation.symbol };
  }
  if (provider.implementation.kind === "host-callable") {
    const record = resolveRuntimeHostCapabilityFuncRecord(
      prepared!.manifest.hostCapabilityRecords,
      provider.implementation.capability,
    );
    return { arm: "host", module: record.module, field: record.field };
  }
  throw new Error(`IR string-concat provider ${provider.id} is not a callable implementation`);
}

/** The one string-charCodeAt feature row; named once so no caller spells it. */
const STRING_CHAR_CODE_AT_RUNTIME_FEATURE = STRING_CHAR_CODE_AT_RUNTIME_FEATURES[0];

/**
 * (#3526 F2-S7) Which arm of the guarded `charCodeAt` seam the frozen manifest
 * selected, or `undefined` when no manifest carries the row.
 *
 * The family's fifth twin, and the first whose two arms share ONE
 * implementation kind: both rows are `runtime-callable`, so the discriminator
 * is the provider **ID**, not the kind. That is not an accident of spelling —
 * neither arm is an import. Both are DEFINED helpers minted on demand
 * (`ensureHostCharCodeAtGuarded` / `ensureNativeCharCodeAtHelper`), which is
 * why this twin returns no module: there is no import-section position to
 * locate, and the host arm's `capabilities` are what its helper needs
 * REGISTERED (`wasm:js-string.charCodeAt` and `.length`), not what it is.
 */
export function preparedStringCharCodeAtProvider(
  prepared: PreparedIrRuntimeManifest | undefined,
):
  | { readonly arm: "host"; readonly symbol: string; readonly capabilities: readonly string[] }
  | { readonly arm: "native"; readonly symbol: string }
  | undefined {
  const provider: RuntimeProviderDefinition | undefined = prepared?.manifest.providers.find(
    (candidate) => candidate.feature === STRING_CHAR_CODE_AT_RUNTIME_FEATURE,
  );
  if (!provider) return undefined;
  if (provider.implementation.kind !== "runtime-callable") {
    throw new Error(`IR string-char-code-at provider ${provider.id} is not a charCodeAt implementation`);
  }
  return provider.id === "host.js.string.char_code_at"
    ? { arm: "host", symbol: provider.implementation.symbol, capabilities: provider.hostCapabilities }
    : { arm: "native", symbol: provider.implementation.symbol };
}

/** The one batched many-arity feature row; named once so no caller spells it. */
const STRING_CONCAT_MANY_RUNTIME_FEATURE = STRING_CONCAT_MANY_RUNTIME_FEATURES[0];

/**
 * (#3526 F2-S6) Which arm of the BATCHED many-arity concat seam the frozen
 * manifest selected, at one concrete `arity`, or `undefined` when no manifest
 * carries the row.
 *
 * The family's distinguishing move: one frozen row answers every arity, and
 * the CONCRETE import or symbol is derived here rather than stored. The host
 * arm returns the derived module/field AND the derived params, because the
 * caller mints the import itself (`ensureLateImport`) and the record is the
 * only authority for its shape; the native arm returns the derived symbol,
 * range-checked against the row.
 *
 * Late minting is deliberate and is the contract, not an accident: the host
 * import's POSITION in the import section is what the emitted bytes depend on
 * (the census measured `__concat_5` landing at import index 21 of 27 on the
 * async fixture), and a freeze-time registration would move every batching
 * cell by design.
 */
export function preparedStringConcatManyProvider(
  prepared: PreparedIrRuntimeManifest | undefined,
  arity: number,
):
  | {
      readonly arm: "host";
      readonly module: string;
      readonly field: string;
      readonly params: readonly RuntimeHostCapabilityValueType[];
      readonly results: readonly RuntimeHostCapabilityValueType[];
    }
  | { readonly arm: "native"; readonly symbol: string }
  | undefined {
  const provider: RuntimeProviderDefinition | undefined = prepared?.manifest.providers.find(
    (candidate) => candidate.feature === STRING_CONCAT_MANY_RUNTIME_FEATURE,
  );
  if (!provider) return undefined;
  if (provider.implementation.kind === "runtime-callable-family") {
    const { symbolPrefix, arity: range } = provider.implementation;
    if (arity < range.min || arity > range.max) {
      throw new Error(`IR string-concat-many provider ${provider.id} does not cover arity ${arity}`);
    }
    return { arm: "native", symbol: `${symbolPrefix}${arity}` };
  }
  if (provider.implementation.kind === "host-callable-family") {
    const row = resolveRuntimeHostCapabilityFuncFamilyRecord(
      prepared!.manifest.hostCapabilityRecords,
      provider.implementation.capability,
      arity,
    );
    return { arm: "host", module: row.module, field: row.field, params: row.params, results: row.results };
  }
  throw new Error(`IR string-concat-many provider ${provider.id} is not a callable family implementation`);
}

/** The two string-const feature rows, one per import namespace; named once so no caller spells them. */
const STRING_CONST_RUNTIME_FEATURE = STRING_CONST_RUNTIME_FEATURES[0];
const STRING_CONST_UTF16_RUNTIME_FEATURE = STRING_CONST_RUNTIME_FEATURES[1];

/** The frozen feature row a literal answers to, by the ONE derivation. */
export function stringConstFeatureFor(utf16: boolean): StringConstRuntimeFeature {
  return utf16 ? STRING_CONST_UTF16_RUNTIME_FEATURE : STRING_CONST_RUNTIME_FEATURE;
}

/**
 * (#3526 F2-S8) Which arm of the string LITERAL STORAGE seam the frozen
 * manifest selected for `feature`, or `undefined` when no manifest carries that
 * row.
 *
 * The family's last twin, and the first whose arms are not callables at all.
 * The host arm returns the import MODULE and the field SCHEME — never a field,
 * because there is one field per literal and the scheme is what derives it. The
 * native arm returns the Program-ABI global ROLE, which the consumer resolves
 * to the interned literal's global; it can never return an index, because the
 * manifest freezes before `internNativeStringLiteral` allocates one.
 *
 * `resolveRuntimeHostCapabilityGlobalRecord` is the fail-closed kind guard, the
 * mirror of the func one every sibling takes: a callable capability has no
 * global spelling, so admitting one here would build a nonsense binding.
 */
export function preparedStringConstProvider(
  prepared: PreparedIrRuntimeManifest | undefined,
  feature: StringConstRuntimeFeature,
):
  | { readonly arm: "host"; readonly module: string; readonly scheme: RuntimeHostCapabilityFieldScheme }
  | { readonly arm: "native"; readonly role: "native-string-literal" }
  | undefined {
  const provider: RuntimeProviderDefinition | undefined = prepared?.manifest.providers.find(
    (candidate) => candidate.feature === feature,
  );
  if (!provider) return undefined;
  if (provider.implementation.kind === "native-global") {
    return { arm: "native", role: provider.implementation.role };
  }
  if (provider.implementation.kind === "host-global") {
    const record = resolveRuntimeHostCapabilityGlobalRecord(
      prepared!.manifest.hostCapabilityRecords,
      provider.implementation.capability,
    );
    return { arm: "host", module: record.module, scheme: record.field.scheme };
  }
  throw new Error(`IR string-const provider ${provider.id} is not a literal-storage implementation`);
}

/** The one host-callback-wrap feature row; named once so no caller spells it. */
const HOST_CALLBACK_WRAP_RUNTIME_FEATURE = HOST_CALLBACK_WRAP_RUNTIME_FEATURES[0];

/** The one `%Function.prototype%` call feature row; named once so no caller spells it. */
const FUNCTION_PROTOTYPE_CALL_RUNTIME_FEATURE = FUNCTION_PROTOTYPE_CALL_RUNTIME_FEATURES[0];

/**
 * (#3526 F3-S1) Which arm of the HOST CALLBACK MAKER seam the frozen manifest
 * selected, or `undefined` when no manifest carries the row.
 *
 * Family 3's first twin, and the first in the issue whose two arms are not two
 * spellings of one crossing. The host arm returns the maker's exact import
 * MODULE, FIELD and ABI, read off the reused `async.callback.wrap` record — the
 * caller binds the pre-pass's existing funcMap index by that key and registers
 * nothing. The native arm returns the dispatcher ROLE and no spelling at all,
 * because the exact standalone-DOM lane emits no maker: the row is the licence
 * for an emission that does not happen, so returning a target would be a lie
 * rather than a shortcut.
 *
 * Read post-freeze only — `preregisterDynamicSupport` and the resolve arms.
 * from-ast runs in Phase 1, before `freeze()`, and reads the STATIC catalogue
 * record instead.
 */
export function preparedHostCallbackWrapProvider(prepared: PreparedIrRuntimeManifest | undefined):
  | {
      readonly arm: "host";
      readonly module: string;
      readonly field: string;
      readonly params: readonly string[];
      readonly results: readonly string[];
    }
  | { readonly arm: "native-dispatch"; readonly service: "standalone-dom-callback-dispatch" }
  | undefined {
  const provider: RuntimeProviderDefinition | undefined = prepared?.manifest.providers.find(
    (candidate) => candidate.feature === HOST_CALLBACK_WRAP_RUNTIME_FEATURE,
  );
  if (!provider) return undefined;
  if (provider.implementation.kind === "native-dispatch") {
    return { arm: "native-dispatch", service: provider.implementation.service };
  }
  if (provider.implementation.kind === "host-callable") {
    const record = resolveRuntimeHostCapabilityFuncRecord(
      prepared!.manifest.hostCapabilityRecords,
      provider.implementation.capability,
    );
    return { arm: "host", module: record.module, field: record.field, params: record.params, results: record.results };
  }
  throw new Error(`IR host-callback-wrap provider ${provider.id} is not a callback-boundary implementation`);
}

/**
 * (#3526 F3-S3) The frozen `%Function.prototype%` call arm, or `undefined` when
 * the manifest carries no row for the feature — which is every adapter whose
 * policy resolved `unsupported`, and every program that calls no
 * `Function.prototype(...)` at all.
 *
 * The seam has ONE admitting arm, so this returns the runtime symbol and the
 * signature that names its ABI rather than a discriminated union: there is no
 * host sibling a caller could have to distinguish. A row whose implementation
 * is not `runtime-callable` is a manifest defect, not a lane this seam does not
 * serve, so it throws rather than answering `undefined`.
 *
 * Read post-freeze only — `preregisterDynamicSupport`. from-ast runs in Phase 1,
 * before `freeze()`, and projects the RESOLVED POLICY instead.
 */
export function preparedFunctionPrototypeCallProvider(prepared: PreparedIrRuntimeManifest | undefined):
  | {
      readonly arm: "native";
      readonly symbol: string;
      readonly signature: IntrinsicSignature | undefined;
    }
  | undefined {
  const provider: RuntimeProviderDefinition | undefined = prepared?.manifest.providers.find(
    (candidate) => candidate.feature === FUNCTION_PROTOTYPE_CALL_RUNTIME_FEATURE,
  );
  if (!provider) return undefined;
  if (provider.implementation.kind === "runtime-callable") {
    return { arm: "native", symbol: provider.implementation.symbol, signature: provider.signature };
  }
  throw new Error(`IR function-prototype-call provider ${provider.id} is not a runtime-callable implementation`);
}

function sameProvider(left: IrIntrinsicProvider, right: IrIntrinsicProvider): boolean {
  if (left.kind !== right.kind) return false;
  if (left.kind === "backend-op" && right.kind === "backend-op") return left.opcode === right.opcode;
  if (left.kind === "backend-sequence" && right.kind === "backend-sequence") {
    return left.sequence === right.sequence;
  }
  if (left.kind === "backend-composite" && right.kind === "backend-composite") {
    return left.operation === right.operation;
  }
  return (
    left.kind === "callable" &&
    right.kind === "callable" &&
    sameIrCallableBinding(left.target.binding, right.target.binding) &&
    left.target.name === right.target.name
  );
}

function attachProvidersToBuffer(
  buffer: readonly IrInstr[],
  providers: ReadonlyMap<IrInstrIntrinsic["id"], RuntimeProviderPlan>,
  capabilityRecords: readonly RuntimeHostCapabilityRecord[],
): readonly IrInstr[] {
  const mapBuffer = (nestedBuffer: readonly IrInstr[]): readonly IrInstr[] => mapArray(nestedBuffer, mapInstr);
  const mapInstr = (instr: IrInstr): IrInstr => {
    const nested = mapNestedBuffers(instr, mapBuffer);
    if (nested.kind !== "intrinsic") return nested;
    const provider = providers.get(nested.id);
    if (!provider) throw new Error(`IR intrinsic ${nested.id} is absent from the frozen runtime manifest`);
    const attachment = providerAttachment(nested.id, provider, capabilityRecords);
    if (nested.provider) {
      if (!sameProvider(nested.provider, attachment)) {
        throw new Error(`IR intrinsic ${nested.id} already carries a different prepared provider`);
      }
      return nested;
    }
    return { ...nested, provider: attachment };
  };
  return mapBuffer(buffer);
}

interface ProviderFacts {
  readonly providers: ReadonlyMap<IrInstrIntrinsic["id"], RuntimeProviderPlan>;
  readonly capabilityRecords: readonly RuntimeHostCapabilityRecord[];
  readonly projectClocks: boolean;
}

const sameProviderFacts = (one: ProviderFacts, other: ProviderFacts): boolean =>
  one === other ||
  (one.projectClocks === other.projectClocks &&
    isSame([...one.providers], [...other.providers]) &&
    isSame(one.capabilityRecords, other.capabilityRecords));

/** (#9663) The facts of the last build where they are the same, so that they are compared once and not per function. */
let lastProviderFacts: ProviderFacts | undefined;

function providerFacts(facts: ProviderFacts): ProviderFacts {
  if (!lastProviderFacts || !sameProviderFacts(lastProviderFacts, facts)) lastProviderFacts = facts;
  return lastProviderFacts;
}

const attachProviders = remembered((fn, { providers, capabilityRecords, projectClocks }: ProviderFacts): IrFunction => {
  const blocks = mapArray(fn.blocks, (block) => {
    const attached = attachProvidersToBuffer(block.instrs, providers, capabilityRecords);
    const instrs = projectClocks ? mapArray(attached, projectStandaloneAsyncStateInstr) : attached;
    return instrs === block.instrs ? block : { ...block, instrs };
  });
  return blocks === fn.blocks ? fn : { ...fn, blocks };
});

/**
 * Collect semantic intrinsic uses, freeze their complete provider graph, and
 * attach lookup-only provider choices to final IR. This is deliberately after
 * inference and middle-end transforms and before Program-ABI component seal.
 */
export interface IrRuntimeManifestDemands {
  /**
   * (#3526 F1-S3) True when some generator in `functions` stashes a numeric
   * return value. The manifest walk below collects `intrinsic` uses only, so a
   * generator-only module would otherwise freeze NO manifest at all and the
   * seam would have no provider row to answer to. The demand is requested as a
   * feature exactly the way an async plan requests its runtime intents.
   */
  readonly generatorNumberBoxDemand?: boolean;
  /**
   * (#3526 F2-S1) True when some function in `functions` performs a string
   * relational compare. Same shape and same reason as
   * `generatorNumberBoxDemand`: the seam is a plain `call` through the
   * `__ir_str_compare` sentinel func-ref, not an `intrinsic` the walk below
   * collects, so a compare-only module would otherwise freeze no manifest at
   * all and the resolve arm would have no provider row to read.
   */
  readonly stringCompareDemand?: boolean;
  /**
   * (#3526 F2-S3) True when some function in `functions` compares two strings
   * for equality. Same shape and same reason as `stringCompareDemand`, read off
   * the `string.eq` instruction population: the instruction exists, but it is
   * not an `intrinsic`, so the walk below never collects it and an eq-only
   * module would otherwise freeze no manifest at all.
   */
  readonly stringEqDemand?: boolean;
  /**
   * (#3526 F2-S4) True when some function in `functions` reads a string's
   * `.length`. Same shape and same reason as `stringEqDemand`, read off the
   * `string.len` instruction population. It matters MORE here than for either
   * predecessor: `string.len` resolves through no callable symbol at all, so
   * the frozen row is the only place the physical choice can live, and a
   * length-only module that froze no manifest would leave the attachment pass
   * with nothing to read.
   */
  readonly stringLenDemand?: boolean;
  /**
   * (#3526 F2-S5) Which concat MODES some function in `functions` performs.
   * Same shape and same reason as `stringLenDemand`, read off the
   * `string.concat` instruction population — but a PAIR rather than a flag,
   * because the seam has two feature rows and a module with no builder loop
   * must not freeze an `owned-append` provider it will never call.
   */
  readonly stringConcatDemand?: { readonly immutable: boolean; readonly owned: boolean };
  /**
   * (#3526 F2-S7) True when some function in `functions` performs a guarded
   * `charCodeAt` read. Same shape and same reason as `stringLenDemand`, but the
   * scan behind it counts TWO producers: the `string.char_code_at` instruction
   * AND the plan-path `intrinsic` calls whose symbol already names the lane. An
   * instr-only demand would freeze a row for a handful of cells and leave every
   * plan-path call with no row to be verified against.
   */
  readonly stringCharCodeAtDemand?: boolean;
  /**
   * (#3526 F2-S6) Which ARITIES some function in `functions` concatenates in
   * one batched call, sorted and unique.
   *
   * Unlike every sibling demand this is scanned AFTER the producing pass, not
   * before it: `batchStringConcat` CREATES the demand, so there is nothing to
   * scan until it has run. An empty list is a module with no fused root, and it
   * freezes no family row at all — the same "no row when nothing concatenates"
   * rule the pair arm follows.
   *
   * The arities are carried rather than a bare flag because they are the
   * checkable part: a frozen row that does not cover a demanded arity is a
   * contract violation the resolve arm can name.
   */
  readonly stringConcatManyDemand?: { readonly arities: readonly number[] };
  /**
   * (#3526 F2-S8) Which literal-storage NAMESPACES some function in
   * `functions` needs. Same shape and same reason as `stringConcatDemand` — a
   * pair, because the seam has two feature rows — but it is load-bearing in a
   * way no sibling demand is.
   *
   * `string.const` has no callable symbol AND no resolve arm: after this slice
   * the frozen row is the only physical authority, and the attachment runs
   * INSIDE the freeze. A module carrying literals that froze no manifest would
   * therefore leave every literal without `storage` and fall silently back to
   * the raw `stringGlobalMap` lookup — byte-identical on the host lane, and so
   * invisible to a byte matrix. That is why `literal` is in the "freeze nothing
   * at all" conjunction below: a module with any `string.const` (or any
   * `extern.regex`, which occupies host globals too) always freezes.
   */
  readonly stringConstDemand?: { readonly literal: boolean; readonly utf16: boolean };
  /**
   * (#3526 F3-S1) Which host callback MAKER arms some function in `functions`
   * crosses, read off the `closure.new` population.
   *
   * A PAIR rather than a flag, and the two halves are not interchangeable: a
   * `hostOneShot` closure is a maker crossing that WILL emit a call, a
   * `domCallbackAuthority` one is a crossing the reserved standalone DOM
   * dispatcher answers with no call at all. Either is demand for the one
   * feature row, because the policy — not the closure — decides which authority
   * may answer; carrying both is what lets the freeze REFUSE a manifest whose
   * selected arm disagrees with the population it was frozen for.
   */
  readonly hostCallbackWrapDemand?: { readonly host: boolean; readonly nativeDispatch: boolean };
  /**
   * (#3526 F3-S3) Whether any built function calls the `%Function.prototype%`
   * helper. Like `generatorNumberBoxDemand` the seam is a plain `call` and not
   * an `IntrinsicUse`, so the demand cannot be recovered from `uses` and is
   * scanned by the caller instead.
   */
  readonly functionPrototypeCallDemand?: boolean;
}

export interface PrepareIrRuntimeManifestInput extends IrRuntimeManifestDemands {
  readonly functions: readonly IrFunction[];
  readonly sourceFile: string;
  readonly policy: RuntimeManifestPolicy;
  /** Exact owner locations for complete multi-source preparation. Missing entries fail. */
  readonly sourceLocationsByUnit?: ReadonlyMap<IrFunction["unitId"], IntrinsicSourceLocation>;
  /** A whole program publishes an explicit frozen manifest even with no runtime demand. */
  readonly includeEmpty?: true;
  /** Explicit complete whole-program scan. Omission retains historical automatic demand behavior. */
  readonly builtinDemands?: readonly IrNativeAsyncCallableDemand[];
  /** Separate complete vector-callable occurrence census; omission preserves legacy selection. */
  readonly vectorDemands?: readonly IrVectorCallableDemand[];
  /**
   * (#9159) Whether a function calls an entry of the native formatter. `builtinDemands` holds the calls of ToString; the
   * other entry, the radix body, is a support function of the program.
   */
  readonly numberFormatDemand?: boolean;
}

/** Preserve the exact semantic owner when a per-function producer rejects. */
export class IrRuntimeFunctionPreparationError extends Error {
  constructor(
    readonly unitId: IrFunction["unitId"],
    cause: unknown,
  ) {
    super(cause instanceof Error ? cause.message : String(cause), { cause });
    this.name = "IrRuntimeFunctionPreparationError";
  }
}

export function prepareIrRuntimeManifest(
  input: PrepareIrRuntimeManifestInput & { readonly includeEmpty: true },
): PreparedIrRuntimeManifest;
export function prepareIrRuntimeManifest(input: PrepareIrRuntimeManifestInput): PreparedIrRuntimeManifest | undefined;
export function prepareIrRuntimeManifest(input: PrepareIrRuntimeManifestInput): PreparedIrRuntimeManifest | undefined {
  if (input.builtinDemands) assertNativeAsyncCallableDemands(input.functions, input.builtinDemands);
  if (input.vectorDemands) assertVectorCallableDemands(input.functions, input.vectorDemands);
  const uses: Array<{
    readonly unitId: IrFunction["unitId"];
    readonly location: IntrinsicSourceLocation;
    readonly instr: IrInstrIntrinsic;
    readonly argumentTypes: readonly IrType[];
  }> = [];
  const asyncPlans = new Map<IrFunction["unitId"], IrAsyncPlan>();
  const runtimeCallFeatures = new Set<RuntimeFeature>();
  for (const fn of input.functions) {
    try {
      const sourceLocation = input.sourceLocationsByUnit?.get(fn.unitId);
      if (input.sourceLocationsByUnit && !sourceLocation) {
        throw new Error(`IR runtime preparation has no source location for ${fn.unitId}`);
      }
      if (fn.asyncPlan) {
        const funcKind = PLAN_FUNC_KIND[fn.asyncPlan.kind];
        if (fn.funcKind !== funcKind) {
          throw new Error(`IR async plan owner ${fn.name} is not marked funcKind=${funcKind}`);
        }
        if (fn.asyncPlan.ownerUnitId !== fn.unitId) {
          throw new Error(`IR async plan owner mismatch for ${fn.name}: ${fn.asyncPlan.ownerUnitId} != ${fn.unitId}`);
        }
        asyncPlans.set(fn.unitId, createIrAsyncPlan(fn.asyncPlan));
      } else if (fn.asyncRuntime) {
        throw new Error(`IR async runtime attachment for ${fn.name} has no semantic async plan`);
      }
      const contents = functionContents(fn);
      for (const { ref } of contents.callables) {
        const declaration = irRuntimeCallableDeclaration(ref);
        if (
          declaration &&
          (declaration.feature === "error.reference.construct" ||
            declaration.feature === "js.number.from-value" ||
            irOrdinaryObjectCallableDeclaration(declaration.ref) ||
            irNumberRemainderCallableDeclaration(declaration.ref))
        )
          runtimeCallFeatures.add(declaration.feature);
      }
      const intrinsics = contents.ofKind("intrinsic");
      const valueTypes = intrinsics.length > 0 ? valueTypesOf(fn) : undefined;
      for (const instr of intrinsics) {
        const argumentTypes = instr.args.map((arg) => {
          const type = valueTypes!.get(arg);
          if (!type) throw new Error(`IR intrinsic ${instr.id} references an untyped SSA value ${arg}`);
          return type;
        });
        uses.push({
          unitId: fn.unitId,
          instr,
          argumentTypes,
          location: {
            file: sourceLocation?.file ?? input.sourceFile,
            line: instr.site?.line ?? sourceLocation?.line ?? 1,
            column: instr.site?.column ?? sourceLocation?.column ?? 0,
          },
        });
      }
    } catch (error) {
      if (!input.sourceLocationsByUnit) throw error;
      throw new IrRuntimeFunctionPreparationError(fn.unitId, error);
    }
  }
  for (const demand of input.builtinDemands ?? [])
    for (const use of demand.uses) {
      const mismatch = nativeAsyncCallablePolicyMismatch(use.feature, input.policy);
      if (mismatch)
        throw new RuntimeManifestInvariantError("provider-target-unavailable", mismatch, use.feature, use.feature);
      runtimeCallFeatures.add(use.feature);
    }
  for (const demand of input.vectorDemands ?? [])
    for (const use of demand.uses) {
      const mismatch = vectorCallablePolicyMismatch(use.feature, input.policy);
      if (mismatch)
        throw new RuntimeManifestInvariantError("provider-target-unavailable", mismatch, use.feature, use.feature);
      runtimeCallFeatures.add(use.feature);
    }
  if (
    !input.includeEmpty &&
    uses.length === 0 &&
    asyncPlans.size === 0 &&
    runtimeCallFeatures.size === 0 &&
    !input.generatorNumberBoxDemand &&
    !input.stringCompareDemand &&
    !input.stringEqDemand &&
    !input.stringLenDemand &&
    !input.stringConcatDemand?.immutable &&
    !input.stringConcatDemand?.owned &&
    !input.stringCharCodeAtDemand &&
    (input.stringConcatManyDemand?.arities.length ?? 0) === 0 &&
    !input.stringConstDemand?.literal &&
    !input.stringConstDemand?.utf16 &&
    !input.hostCallbackWrapDemand?.host &&
    !input.hostCallbackWrapDemand?.nativeDispatch &&
    !input.functionPrototypeCallDemand &&
    !input.numberFormatDemand
  ) {
    return undefined;
  }

  const builder = new RuntimeManifestBuilder(input.policy);
  for (const feature of runtimeCallFeatures) builder.requestFeature(feature);
  for (const plan of asyncPlans.values()) {
    for (const intent of plan.runtimeIntents) builder.requestFeature(intent);
  }
  if (input.generatorNumberBoxDemand) builder.requestFeature(GENERATOR_NUMBER_BOX_RUNTIME_FEATURE);
  if (input.stringCompareDemand) builder.requestFeature(STRING_COMPARE_RUNTIME_FEATURE);
  if (input.stringEqDemand) builder.requestFeature(STRING_EQ_RUNTIME_FEATURE);
  if (input.stringLenDemand) builder.requestFeature(STRING_LEN_RUNTIME_FEATURE);
  if (input.stringConcatDemand?.immutable) builder.requestFeature(STRING_CONCAT_RUNTIME_FEATURE);
  if (input.stringConcatDemand?.owned) builder.requestFeature(STRING_CONCAT_OWNED_RUNTIME_FEATURE);
  if (input.stringCharCodeAtDemand) builder.requestFeature(STRING_CHAR_CODE_AT_RUNTIME_FEATURE);
  if ((input.stringConcatManyDemand?.arities.length ?? 0) > 0) {
    builder.requestFeature(STRING_CONCAT_MANY_RUNTIME_FEATURE);
  }
  if (input.stringConstDemand?.literal) builder.requestFeature(STRING_CONST_RUNTIME_FEATURE);
  if (input.stringConstDemand?.utf16) builder.requestFeature(STRING_CONST_UTF16_RUNTIME_FEATURE);
  if (input.hostCallbackWrapDemand?.host || input.hostCallbackWrapDemand?.nativeDispatch) {
    builder.requestFeature(HOST_CALLBACK_WRAP_RUNTIME_FEATURE);
  }
  if (input.functionPrototypeCallDemand) builder.requestFeature(FUNCTION_PROTOTYPE_CALL_RUNTIME_FEATURE);
  if (input.numberFormatDemand) builder.requestFeature(NUMBER_TO_STRING_RUNTIME_FEATURE);
  for (const { unitId, instr, argumentTypes, location } of uses) {
    try {
      const definition = INTRINSIC_DEFINITIONS[instr.id];
      if (!instr.resultType || !irTypeEquals(instr.resultType, definition.signature.result)) {
        throw new Error(`IR intrinsic ${instr.id} has a result outside its semantic signature`);
      }
      builder.addIntrinsicUse(
        {
          id: instr.id,
          version: instr.version,
          argumentTypes,
          resultType: instr.resultType,
          location,
        },
        intrinsicEffectEvidence(instr),
      );
    } catch (error) {
      if (!input.sourceLocationsByUnit) throw error;
      throw new IrRuntimeFunctionPreparationError(unitId, error);
    }
  }
  const manifest = builder.freeze();
  // The explicit whole-program demand vector is the compatibility boundary.
  // Authenticate the selected frozen row by contents, not catalogue object identity.
  const projectClocks =
    input.builtinDemands?.some((demand) => demand.uses.some((use) => use.feature === "async.native.clock-zero")) ??
    false;
  if (projectClocks) {
    const clockProviders = manifest.providers.filter(
      (provider) =>
        provider.feature === "async.native.clock-zero" ||
        provider.id === "native.async.clock-zero" ||
        provider.implementation.kind === "standalone-clock-zero",
    );
    const mismatch = nativeAsyncCallablePolicyMismatch("async.native.clock-zero", manifest.policy);
    if (mismatch) throw new Error(mismatch);
    if (clockProviders.length !== 1 || nativeAsyncProviderMismatch(clockProviders[0]!) !== undefined)
      throw new Error("standalone async clock snapshot requires the unique canonical frozen clock provider");
  }
  const providers = new Map<IrInstrIntrinsic["id"], RuntimeProviderPlan>();
  for (const use of manifest.intrinsicUses) {
    providers.set(use.id, builder.resolveProvider(INTRINSIC_DEFINITIONS[use.id].feature));
  }
  const attachAsyncRuntime = (fn: IrFunction): IrFunction => {
    const plan = asyncPlans.get(fn.unitId);
    if (!plan) return fn;
    const intents = new Set<string>(plan.runtimeIntents);
    const selectedProviders = Object.freeze(manifest.providers.filter((provider) => intents.has(provider.feature)));
    if (selectedProviders.length !== intents.size) {
      throw new Error(`IR async runtime attachment for ${fn.name} is missing an exact provider`);
    }
    const nativeProjection = selectedProviders.every((provider) => provider.implementation.kind === "native-managed");
    const hostProjection = selectedProviders.every(
      (provider) =>
        provider.implementation.kind === "host-capability" || provider.implementation.kind === "host-managed",
    );
    if (!nativeProjection && !hostProjection) {
      throw new Error(`IR async runtime attachment for ${fn.name} mixes host and native providers`);
    }
    const capabilities = new Set<PreparedAsyncHostCapabilityId>();
    for (const provider of selectedProviders) {
      for (const capability of provider.hostCapabilities) {
        // The closed Promise adapter projection includes the separately typed
        // numeric bridge. Its f64 signatures are retained by the materializer;
        // unrelated capability records still fail closed.
        if (!isPreparedAsyncHostCapabilityId(capability)) {
          throw new Error(`IR async runtime attachment for ${fn.name} requested non-async capability ${capability}`);
        }
        capabilities.add(capability);
      }
    }
    const records = manifest.hostCapabilityRecords
      .filter((record) => isPreparedAsyncHostCapabilityId(record.capability) && capabilities.has(record.capability))
      .map(asPreparedAsyncHostAdapter);
    if (records.length !== capabilities.size) {
      throw new Error(`IR async runtime attachment for ${fn.name} is missing a frozen capability record`);
    }
    const states = Object.freeze(
      plan.states.map((state) => {
        const attached = attachProvidersToBuffer(state.body, providers, manifest.hostCapabilityRecords);
        const body = nativeProjection ? mapArray(attached, projectStandaloneAsyncStateInstr) : attached;
        return body === state.body ? state : Object.freeze({ ...state, body });
      }),
    );
    const backendRequirements = projectRuntimeBackendRequirements(selectedProviders);
    const runtime = nativeProjection
      ? createPreparedIrAsyncRuntime({
          kind: "standalone-native-wasmgc",
          plan,
          manifest,
          providers: selectedProviders,
          backendRequirements,
          adapters: Object.freeze([] as const),
          states,
        })
      : createPreparedIrAsyncRuntime({
          kind: "host-wasmgc",
          plan,
          manifest,
          providers: selectedProviders,
          backendRequirements,
          adapters: Object.freeze(
            records.map((record) =>
              Object.freeze({
                capability: record.capability,
                target: irImportFuncRef(record.module, record.field, record.field),
                record,
              }),
            ),
          ),
          states,
        });
    if (fn.asyncRuntime && JSON.stringify(fn.asyncRuntime) !== JSON.stringify(runtime)) {
      throw new Error(`IR async runtime attachment for ${fn.name} differs from the frozen manifest`);
    }
    return { ...fn, asyncPlan: plan, asyncRuntime: runtime };
  };
  const facts = providerFacts({ providers, capabilityRecords: manifest.hostCapabilityRecords, projectClocks });
  return Object.freeze({
    // (#7704) Not frozen: the attached functions can still change, so a frozen array over them would be trusted as
    // deeply frozen prepared data. The program that receives them freezes them in place, bottom-up
    // (`freezePreparedIrRuntimeValue`). This handover record is frozen only at the top and is never asked for deep
    // trust: it is not prepared data.
    functions: input.functions.map((fn) => {
      try {
        const attached = attachAsyncRuntime(attachProviders(fn, facts));
        if (input.builtinDemands) assertNativeAsyncRuntimeCallables(attached);
        return attached;
      } catch (error) {
        if (!input.sourceLocationsByUnit) throw error;
        throw new IrRuntimeFunctionPreparationError(fn.unitId, error);
      }
    }),
    manifest,
    providers,
  });
}
