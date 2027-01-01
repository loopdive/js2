// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type {
  CopyingConcatSlots,
  LiteralStringEqualitySlots,
  ProgramTextSlots,
  TypeDef,
} from "../../../wasm/model/module-records.js";
import { recordTruthinessCarrier } from "./truthiness-profile.js";
import type { NativeBigIntReservations } from "../resources/native-bigint.js";
import type { AllocSiteId } from "../../../ir/core/nodes.js";
import type { IrStringEncoding } from "../../../ir/core/string-types.js";
import type { IrFuncRef, IrGlobalRef } from "../../../ir/core/value-references.js";
import type { IrBindingId, IrUnitId } from "../../../shared/contracts/ir-identity.js";
import type { NativeNumberFormatStringLayoutPlan } from "./native-number-format.js";
import { declareNativeDecimalResources } from "../resources/native-decimal-binary64.js";
import { preparedStringLenProvider } from "../../../ir/runtime/intrinsic-preparation.js";
import { invocationFailureMessage } from "../resources/native-invocation.js";
import type { NativeInvocationRequirements } from "../../../ir/program/native-invocation-requirements.js";
import type { NativeRealmRequirements } from "../../../ir/program/native-realm-requirements.js";
import {
  planNativeRealmLiterals,
  readNativeRealmLiteralInput,
  type NativeRealmLiteralPlan,
  type NativeRealmLiteralInput,
} from "./native-realm-literals.js";
import { nativeStringInvocationRequirements } from "./native-invocation-abi.js";
import { selectNativeBooleans, type NativeBooleanSelection } from "./native-primitive-boundary-abi.js";
import type { PreparedIrProgramFailure } from "../../../ir/program/prepared-contracts.js";
import {
  occurrenceAt,
  isProjected,
  occurrenceBuffer,
  collectNativeStringValueDemands,
  type NativeStringValueDemands,
  type NativeStringValueLiteralDemand,
} from "../../../ir/program/native-string-value-demands.js";
import {
  assertNativeValueResourcePlanFor,
  type NativeValueResourcePlan,
} from "../../../ir/program/native-value-resources.js";
import { freezePreparedIrValue, preparedIrDataMismatch } from "../../../ir/program/data.js";
import { PreparedIrProgramInvariantError } from "../../../ir/program/errors.js";
import type { LoweredInstr, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  NativeStringValueDeclaration,
  NativeStringValueReservationStep,
} from "../../../runtime/wasmgc/values/native-resource-declaration-types.js";
import type {
  PhysicalModuleReservations,
  TypeReservation,
  GlobalReservation,
  FunctionReservation,
} from "../../../wasm/physical/module-reservations.js";
import {
  selectNativeStringLiteral,
  type NativeStringLiteralSelection,
} from "../../../runtime/wasmgc/values/string-literal-bodies.js";
import {
  declareNativeStringLiteralTypes,
  nativeStringLiteralInstrs,
  nativeStringTypeKeys,
  declareNativeStringLiteralResources,
  reserveNativeStringLiteralResources,
  fillNativeStringLiteralResources,
  requireCompletedNativeStringLiterals,
  nativeStringLiteralReservationInventory,
  oversizedNativeTexts,
  type NativeStringLiteralRequirements,
  type NativeStringLiteralReservations,
  type NativeStringLiteralTypeReservations,
} from "../resources/native-string-literals.js";
import {
  declareNativeStringFlattenResources,
  reserveNativeStringFlattenResources,
  fillNativeStringFlattenResources,
  requireCompletedNativeStringFlatten,
  type NativeStringFlattenReservations,
} from "../resources/native-string-flatten.js";
import {
  declareNativeStringNumberResources,
  reserveNativeStringNumberResources,
  fillNativeStringNumberResources,
  requireCompletedNativeStringNumber,
  type NativeStringNumberReservations,
} from "../resources/native-string-number.js";
import {
  declareNativeStringEqualityResources,
  reserveNativeStringEqualityResources,
  fillNativeStringEqualityResources,
  requireCompletedNativeStringEquality,
  type NativeStringEqualityReservations,
} from "../resources/native-string-equality.js";
import {
  declareNativeValueResources,
  reserveNativeValueResources,
  fillNativeValueResources,
  requireCompletedNativeValues,
  type NativeValueReservations,
  type NativeValueDependencies,
} from "../resources/native-values.js";
import {
  declareNativeBooleanResources,
  reserveNativeBooleanResources,
  reserveNativeBooleanBoxResources,
  fillNativeBooleanResources,
  fillNativeBooleanBoxResources,
  requireCompletedNativeBooleans,
  requireCompletedNativeBooleanBoxes,
  type NativeBooleanReservations,
  type NativeBooleanBoxReservations,
} from "../resources/native-booleans.js";
import { GENERATOR_RUNNING_MESSAGE } from "./native-generator-frames.js";
import { selectNativeValueResources } from "./native-value-selection.js";
import {
  preparedTruthLayout,
  declareNativeDynamicValueResources,
  reserveNativeDynamicValueResources,
  fillNativeDynamicValueResources,
  requireCompletedNativeDynamicValues,
  publishNativeDynamicValues,
  UNSUPPORTED_SITE,
  type NativeDynamicValueSelection,
  type NativeDynamicValueReservations,
} from "../resources/native-dynamic-values.js";
import {
  deriveNativeStringOutputRequirements,
  assertNativeStringOutputRequirementsCurrent,
  type NativeStringOutputRequirements,
} from "../../../ir/program/native-string-output-requirements.js";
import { planNativeStringOutputResources, type NativeStringOutputPhysicalPlan } from "./native-string-output.js";
import {
  reserveNativeStringOutputResources,
  nativeStringOutputReservationInventory,
  copyingConcatSlots,
  fillNativeStringOutputResources,
  requireCompletedNativeStringOutput,
  publishNativeStringOutput,
  type NativeStringOutputReservations,
} from "../resources/native-string-output.js";

import { NATIVE_REGEXP_WORD_ARRAY } from "../../../runtime/wasmgc/values/regexp-carrier-layouts.js";
import type { NativeRegExpLiteralProgram } from "../../../runtime/contracts/regexp-bytecode.js";
import {
  declareNativeRegExpLiteralResources,
  reserveNativeRegExpLiteralResources,
} from "../resources/native-regexp-literals.js";

export interface NativeStringValueOptions {
  readonly representation: "native-string";
  readonly stringConcatEmptyIdentity?: boolean;
  readonly utf8Storage: boolean;
}
export interface NativeStringValuePhysicalPlan {
  readonly key: string;
  readonly mode: "literals" | "number-boundary" | "realm-bootstrap";
  readonly booleans?: NativeBooleanSelection;
  readonly dynamicValues?: NativeDynamicValueSelection;
  /** (#7354 Str) An executable `string.eq` joins the lazy equality resource. */
  readonly equality?: true;
  readonly output?: NativeStringOutputPhysicalPlan;
  readonly regexpPrograms?: readonly NativeRegExpLiteralProgram[];
  readonly literalRequirements: NativeStringLiteralRequirements;
  readonly literalUses: readonly { readonly demandIndex: number; readonly cacheKey: string }[];
  readonly declarations: readonly NativeStringValueDeclaration[];
  readonly reservationSteps: readonly NativeStringValueReservationStep[];
}
export type NativeStringValuePlanningOutcome =
  | { readonly kind: "none" }
  | {
      readonly kind: "planned";
      readonly plan: NativeStringValuePhysicalPlan;
      readonly outputRequirements?: NativeStringOutputRequirements;
      readonly invocationRequirements?: NativeInvocationRequirements;
      readonly realmLiterals?: NativeRealmLiteralPlan;
    }
  | PreparedIrProgramFailure;
export interface NativeStringValueReservationInput extends NativeRealmLiteralInput {
  readonly demands: NativeStringValueDemands;
  readonly plan: NativeStringValuePhysicalPlan;
  readonly valueRequirements?: NativeValueResourcePlan;
  readonly outputRequirements?: NativeStringOutputRequirements;
  readonly invocationRequirements?: NativeInvocationRequirements;
}
export type NativeStringValueResourceRow =
  | { readonly key: string; readonly space: "type"; readonly reservation: TypeReservation }
  | { readonly key: string; readonly space: "global"; readonly reservation: GlobalReservation }
  | { readonly key: string; readonly space: "function"; readonly reservation: FunctionReservation };
export interface NativeStringValueReservations {
  readonly strings: NativeStringLiteralReservations;
  readonly flatten?: NativeStringFlattenReservations;
  readonly equality?: NativeStringEqualityReservations;
  readonly output?: NativeStringOutputReservations;
  readonly regexp?: {
    readonly words: TypeReservation;
    readonly literals: ReturnType<typeof reserveNativeRegExpLiteralResources>;
  };
  readonly number?: {
    readonly flatten: NativeStringFlattenReservations;
    readonly scanner: NativeStringNumberReservations;
    readonly values: NativeValueReservations;
    readonly dependencies: NativeValueDependencies;
    readonly booleans?: NativeBooleanReservations;
    readonly booleanBoxes?: NativeBooleanBoxReservations;
    readonly dynamicValues?: NativeDynamicValueReservations;
  };
}
function fail(detail: string): never {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", "native string values: " + detail);
}
function same(a: unknown, b: unknown, detail: string) {
  if (preparedIrDataMismatch(a, b) !== undefined) fail(detail);
}
function located(demands: NativeStringValueDemands, occurrence: number, detail: string): PreparedIrProgramFailure {
  const id = occurrenceBuffer(demands, occurrence).ownerUnitId;
  const program = demands.program;
  const derived = program.derivedUnits.find((row) => row.id === id);
  const sourceUnit = program.inventory.allUnits.find((row) => row.id === id);
  const terminal = derived?.terminalOwnerId ?? sourceUnit?.terminalOwnerId ?? id;
  const owner = program.inventory.terminalUnits.find((row) => row.id === terminal);
  const source = owner && program.inventory.sources.find((row) => row.id === owner.sourceId);
  if (!owner || !source) fail("cannot locate demand: " + detail);
  return {
    kind: "unsupported",
    code: "body-shape-rejected",
    stage: "build",
    detail,
    unitId: owner.id,
    sourceFile: source.sourceKey,
    location: {
      sourceId: owner.sourceId,
      line: owner.line,
      column: owner.column,
      declarationStart: owner.declarationStart,
      declarationEnd: owner.declarationEnd,
    },
  };
}
function tuple(
  ownerUnitId: IrUnitId,
  value: string,
  alloc?: AllocSiteId,
  storage?: IrGlobalRef,
  materializer?: IrFuncRef,
) {
  return { ownerUnitId, value, alloc, storage, materializer };
}
function demandTuple(demands: NativeStringValueDemands, index: number) {
  const demand = demands.literals[index]!;
  if (demand.kind !== "string.const") fail("regex is not a literal binding");
  const occurrence = occurrenceAt(demands, demand.occurrence)!;
  const owner = demands.buffers.at(occurrence.bufferIndex)!.ownerUnitId;
  const i = demand.instruction;
  return tuple(owner, i.value, i.alloc, i.storage, i.materializer);
}
/**
 * Confirm the full tuple within a bucket. Allocation identity and explicit references still use exact equality.
 */
function sameDemandTuple(demands: NativeStringValueDemands, index: number, other: ReturnType<typeof tuple>): boolean {
  const own = demandTuple(demands, index);
  return (
    Object.is(own.value, other.value) &&
    Object.is(own.ownerUnitId, other.ownerUnitId) &&
    Object.is(own.alloc, other.alloc) &&
    preparedIrDataMismatch(own, other) === undefined
  );
}

/**
 * The canonical literal one `string.const` demand selects: its encoding evidence (UTF-8 storage only) and the
 * selection, or why it has none. (#7354 Str) A literal use's cache key is derived from this alone, by the planner
 * and by the Prepared presentation's census.
 */
export function selectNativeLiteralDemand(
  demand: Extract<NativeStringValueLiteralDemand, { kind: "string.const" }>,
  utf8Storage: boolean,
):
  | { readonly encoding?: IrStringEncoding; readonly selection: NativeStringLiteralSelection }
  | { readonly detail: string } {
  let encoding: IrStringEncoding | undefined;
  if (utf8Storage && demand.allocation.encoding.present) {
    const evidence = demand.allocation.encoding.value;
    if (evidence !== "ascii" && evidence !== "utf8-guaranteed" && evidence !== "wtf16")
      return { detail: "invalid consumed string encoding metadata" };
    encoding = evidence;
  }
  try {
    return {
      encoding,
      selection: selectNativeStringLiteral(utf8Storage, utf8Storage, demand.instruction.value, encoding),
    };
  } catch (error) {
    return { detail: String(error) };
  }
}

/** (#9065) A function takes or returns a string, also where no instruction makes or reads one. */
const hasStringSignature = ({ owners }: NativeStringValueDemands): boolean =>
  owners.some(({ projectedFunction: { params, resultTypes } }) =>
    [...params.map(({ type }) => type), ...resultTypes].some(({ kind }) => kind === "string"),
  );

/** Descriptive selection only; coordinator acceptance remains mandatory. */
export function planNativeStringValuePhysical(
  demands: NativeStringValueDemands,
  options: NativeStringValueOptions,
  expectedInvocation?: NativeInvocationRequirements,
  realmRequirements?: NativeRealmRequirements,
): NativeStringValuePlanningOutcome {
  if (options.representation !== "native-string" || typeof options.utf8Storage !== "boolean")
    fail("invalid representation options");
  same(
    demands,
    collectNativeStringValueDemands(demands.program, demands.projection),
    "stale or mismatched demand census",
  );
  const realmLiterals =
    realmRequirements === undefined ? undefined : planNativeRealmLiterals(realmRequirements, options.utf8Storage);
  if (
    realmRequirements &&
    (realmRequirements.program !== demands.program || realmRequirements.projection !== demands.projection)
  )
    fail("foreign realm program/projection");
  const regexpTable = demands.program.runtimeSupport?.regexpLiterals;
  if (
    !regexpTable &&
    realmRequirements?.access.uses.some(
      ({ feature }) => feature === "js.object.create-regexp" || feature === "js.object.shared-regexp",
    )
  )
    fail("RegExp creation has no verified literal table");
  const invocationRequirements = nativeStringInvocationRequirements(demands, options.utf8Storage, expectedInvocation);
  const boolean = selectNativeBooleans(demands, invocationRequirements);
  if (boolean.gap) return located(demands, boolean.gap.occurrence, boolean.gap.detail);
  const outputRequirements = deriveNativeStringOutputRequirements(
    demands,
    Object.freeze({ emptyIdentity: options.stringConcatEmptyIdentity ?? true }),
  );
  if ("kind" in outputRequirements) return outputRequirements;
  const { numbers, booleans, dynamicValues, equality, lengths, calls, generatorFrames, regexpPrograms } =
    selectNativeValueResources(
      demands,
      boolean.selection,
      invocationRequirements !== undefined,
      realmRequirements?.description,
    );
  const literals: { value: string; encoding?: IrStringEncoding }[] = [];
  const uses: { demandIndex: number; cacheKey: string }[] = [];
  const literalIndex = new Map<IrUnitId, Map<string, number[]>>();
  const referenceKeys = new Map<IrBindingId, string>();
  for (const [index, demand] of demands.literals.entries()) {
    if (!isProjected(demands, demand.occurrence)) continue;
    if (demand.kind === "extern.regex")
      return located(demands, demand.occurrence, "regex materialization is not supported by native string values");
    const i = demand.instruction;
    const selected = selectNativeLiteralDemand(demand, options.utf8Storage);
    if ("detail" in selected) return located(demands, demand.occurrence, selected.detail);
    const { encoding, selection } = selected;
    if (
      (i.storage && selection.kind !== "global") ||
      (i.materializer && selection.kind !== "callable") ||
      (i.storage && i.materializer)
    )
      return located(demands, demand.occurrence, "existing literal storage/materializer contradicts native selection");
    const ref = i.storage ?? i.materializer;
    if (ref) {
      if (ref.binding.kind !== "support")
        return located(demands, demand.occurrence, "existing literal reference is not native support storage");
      const { bindingId } = ref.binding;
      if ((referenceKeys.get(bindingId) ?? selection.key) !== selection.key)
        return located(demands, demand.occurrence, "existing literal reference has contradictory selections");
      referenceKeys.set(bindingId, selection.key);
    }
    const literal = demandTuple(demands, index);
    let ownerLiterals = literalIndex.get(literal.ownerUnitId);
    if (!ownerLiterals) literalIndex.set(literal.ownerUnitId, (ownerLiterals = new Map()));
    let matches = ownerLiterals.get(literal.value);
    if (!matches) ownerLiterals.set(literal.value, (matches = []));
    if (
      matches.some((offset) => {
        const use = uses[offset]!;
        return sameDemandTuple(demands, use.demandIndex, literal) && use.cacheKey !== selection.key;
      })
    )
      return located(demands, demand.occurrence, "ambiguous literal emitter tuple");
    literals.push({ value: i.value, encoding });
    matches.push(uses.length);
    uses.push({ demandIndex: index, cacheKey: selection.key });
  }
  // What `preparedNativeStringResolver` lowers onto the plan's resources.
  const usesStrings =
    uses.length > 0 || outputRequirements.binaryConcat || equality || lengths || hasStringSignature(demands);
  if (!numbers && !realmLiterals && !usesStrings) return { kind: "none" };
  const key = "native-string-values:v1";
  const output = outputRequirements.binaryConcat
    ? planNativeStringOutputResources(outputRequirements, {
        key: key + ":output",
        stringKey: key,
        flattenKey: key + ":flatten",
      })
    : undefined;
  // Flattening needs the canonical empty literal.
  if (numbers || realmLiterals || output || equality) literals.push({ value: "", encoding: "wtf16" });
  if (calls) literals.push({ value: "TypeError" }, { value: invocationFailureMessage(invocationRequirements) });
  if (generatorFrames) literals.push({ value: GENERATOR_RUNNING_MESSAGE });
  if (outputRequirements.batchArities.length) literals.push({ value: "undefined" });
  if (realmLiterals) literals.push(...realmLiterals.literals);
  for (const program of regexpPrograms ?? []) {
    literals.push({ value: program.source });
    if (program.originalSource !== undefined) literals.push({ value: program.originalSource });
  }
  const literalRequirements = { key, utf8Storage: options.utf8Storage, literals };
  const values = numbers || realmLiterals ? declareNativeValueResources() : undefined;
  const booleanType = values?.declarations.find((row) => row.role[0] === "values" && row.role[1] === "boolean");
  // Acceptance describes the same recipes the producers later execute. No
  // physical indices, scratch ledger, or post-reservation ABI additions.
  const regexpKey = key + ":regexp";
  const regexpWordsKey = regexpKey + ":words";
  const recipes = [
    declareNativeStringLiteralTypes(key, options.utf8Storage),
    declareNativeStringLiteralResources(literalRequirements),
    ...(regexpPrograms
      ? [
          {
            declarations: [
              {
                key: regexpWordsKey,
                role: ["regexp-literals", "words"],
                space: "type" as const,
                shape: NATIVE_REGEXP_WORD_ARRAY,
              },
            ],
            reservationSteps: [{ phase: "resources" as const, kind: "reserve" as const, resourceKey: regexpWordsKey }],
          },
          declareNativeRegExpLiteralResources(regexpKey, regexpWordsKey, nativeStringTypeKeys(key).any, regexpPrograms),
        ]
      : []),
    ...(values || output || equality
      ? [declareNativeStringFlattenResources(key + ":flatten", key, options.utf8Storage)]
      : []),
    ...(equality ? [declareNativeStringEqualityResources(key + ":equality", key)] : []),
    ...(values ? [declareNativeStringNumberResources(), declareNativeDecimalResources(key), values] : []),
    ...(booleans && booleanType ? [declareNativeBooleanResources(key + ":booleans", booleanType.key, booleans)] : []),
    ...(dynamicValues ? [declareNativeDynamicValueResources(key + ":dynamic", dynamicValues, key)] : []),
    ...(output ? [output] : []),
  ];
  const plan = freezePreparedIrValue({
    key,
    mode: numbers ? "number-boundary" : realmLiterals ? "realm-bootstrap" : "literals",
    ...(booleans ? { booleans } : {}),
    ...(dynamicValues ? { dynamicValues } : {}),
    ...(equality ? { equality } : {}),
    ...(output ? { output } : {}),
    ...(regexpPrograms ? { regexpPrograms } : {}),
    literalRequirements,
    literalUses: uses,
    declarations: recipes.flatMap((recipe) => recipe.declarations),
    reservationSteps: recipes.flatMap((recipe) => recipe.reservationSteps),
  }) as NativeStringValuePhysicalPlan;
  const plans = issuedPlans.get(demands) ?? new WeakMap();
  issuedPlans.set(demands, plans.set(plan, { invocationRequirements, realmLiterals, literalIndex }));
  return {
    kind: "planned",
    ...(output ? { outputRequirements } : {}),
    ...(invocationRequirements ? { invocationRequirements } : {}),
    ...(realmLiterals ? { realmLiterals } : {}),
    plan,
  };
}

/** Offsets into `literalUses`, by owner unit and spelling: the planner's index, which the literal emit selects from. */
type NativeStringLiteralIndex = ReadonlyMap<IrUnitId, ReadonlyMap<string, readonly number[]>>;

/**
 * What `planNativeStringValuePhysical` planned each plan from (its options are in the plan itself). A provenance map,
 * not `issuedPacks`: a use also checks which demands and dependencies the plan was issued for. (#9290) The demands
 * lead to their plans, never a plan to its demands: the finished module keeps its plan, and they are far larger.
 */
interface IssuedPlan {
  readonly literalIndex: NativeStringLiteralIndex;
  readonly invocationRequirements?: NativeInvocationRequirements;
  readonly realmLiterals?: NativeRealmLiteralPlan;
}
const issuedPlans = new WeakMap<NativeStringValueDemands, WeakMap<NativeStringValuePhysicalPlan, IssuedPlan>>();

/**
 * `input.plan` was issued by `planNativeStringValuePhysical` for exactly `input`'s demands, invocation requirements and
 * realm literals. Plan and demands are frozen and derived from a frozen prepared program, so the plan cannot come to
 * disagree with them: a use checks the issue, never re-plans (#7354 Perf6, as Perf4/Perf5 for the realm and
 * invocation requirements).
 */
function planIssuedForInput(input: NativeStringValueReservationInput): IssuedPlan {
  const issued = issuedPlans.get(input.demands)?.get(input.plan);
  if (!issued) fail("demand/plan mismatch: the plan was not issued for these demands");
  if (issued.invocationRequirements !== input.invocationRequirements)
    fail("missing exact issued invocation requirements");
  const utf8Storage = input.plan.literalRequirements.utf8Storage;
  if (issued.realmLiterals !== readNativeRealmLiteralInput(input, utf8Storage)?.realmLiterals)
    fail("missing exact issued realm literals");
  return issued;
}

/** As `planIssuedForInput`, for a caller holding its own options: the plan was issued under the same ones. */
export function assertNativeStringValuePlanIssued(
  input: NativeStringValueReservationInput,
  options: { readonly utf8Storage: boolean; readonly stringConcatEmptyIdentity?: boolean },
): void {
  planIssuedForInput(input);
  if (
    input.plan.literalRequirements.utf8Storage !== options.utf8Storage ||
    (input.plan.output && input.plan.output.options.emptyIdentity !== (options.stringConcatEmptyIdentity ?? true))
  )
    fail("string plan recipe was issued under other options");
}

/**
 * What `reserveNativeStringValueResources` checked and captured once. A use reads it and re-checks nothing (#7380 M3,
 * #7702): the stage validators hold the invariants.
 */
interface Owner {
  readonly input: NativeStringValueReservationInput;
  readonly literalIndex: NativeStringLiteralIndex;
  readonly rows: readonly NativeStringValueResourceRow[];
  filled: boolean;
}
const owners = new WeakMap<NativeStringValueReservations, Owner>();
export function assertNativeStringValueReservationInput(input: NativeStringValueReservationInput): void {
  planIssuedForInput(input);
  if (input.plan.output) {
    if (!input.outputRequirements || input.outputRequirements.demands !== input.demands)
      fail("missing exact output requirements");
    assertNativeStringOutputRequirementsCurrent(input.outputRequirements);
    same(input.outputRequirements.options, input.plan.output.options, "output options changed");
  } else if (input.outputRequirements !== undefined) fail("unexpected output requirements");
  if (input.plan.mode !== "literals") {
    if (!input.valueRequirements) fail("missing issued native value requirements");
    assertNativeValueResourcePlanFor(
      input.valueRequirements,
      input.demands.program,
      input.demands.projection,
      "native-string",
    );
  } else if (input.valueRequirements !== undefined) fail("unexpected native value requirements for literals mode");
}
function ownerFor(pack: NativeStringValueReservations): Owner {
  return owners.get(pack) ?? fail("unreserved or copied string value pack");
}

export function reserveNativeStringValueResources(
  tx: PhysicalModuleReservations,
  input: NativeStringValueReservationInput,
  types: NativeStringLiteralTypeReservations,
): NativeStringValueReservations {
  assertNativeStringValueReservationInput(input);
  const strings = reserveNativeStringLiteralResources(tx, input.plan.literalRequirements, types);
  const regexp =
    input.plan.regexpPrograms &&
    (() => {
      const key = input.plan.key + ":regexp";
      const words = tx.reserveType(key + ":words", {
        ...NATIVE_REGEXP_WORD_ARRAY,
        element: { ...NATIVE_REGEXP_WORD_ARRAY.element },
      });
      const anyString = types.types.find((token) => token.key === nativeStringTypeKeys(input.plan.key).any);
      if (!anyString) fail("missing regexp string storage");
      return Object.freeze({
        words,
        literals: reserveNativeRegExpLiteralResources(tx, key, words, anyString, input.plan.regexpPrograms!),
      });
    })();
  const flatten =
    input.plan.mode !== "literals" || input.plan.output || input.plan.equality
      ? reserveNativeStringFlattenResources(tx, input.plan.key + ":flatten", strings)
      : undefined;
  const equality =
    input.plan.equality && flatten
      ? reserveNativeStringEqualityResources(tx, input.plan.key + ":equality", flatten)
      : undefined;
  let number: NativeStringValueReservations["number"];
  if (input.plan.mode !== "literals") {
    if (!flatten) fail("number resources require flatten");
    const scanner = reserveNativeStringNumberResources(tx, input.valueRequirements!, flatten);
    const dependencies: NativeValueDependencies = Object.freeze({
      strings: { kind: "native-string" as const, stringPack: strings, scanner },
    });
    const values = reserveNativeValueResources(tx, input.valueRequirements!, dependencies);
    const key = input.plan.key + ":booleans";
    const booleanBoxes = input.plan.booleans?.boxMode
      ? reserveNativeBooleanBoxResources(
          tx,
          key,
          values,
          input.valueRequirements!,
          dependencies,
          input.plan.booleans.boxMode,
        )
      : undefined;
    const booleans = input.plan.booleans?.unbox
      ? reserveNativeBooleanResources(tx, key, values, input.valueRequirements!, dependencies)
      : undefined;
    const dynamicValues = input.plan.dynamicValues
      ? reserveNativeDynamicValueResources(
          tx,
          input.plan.key + ":dynamic",
          input.plan.dynamicValues,
          values,
          booleans,
          input.valueRequirements!,
          dependencies,
          input.plan.dynamicValues.strictEqStrings || input.plan.dynamicValues.stringCompare
            ? {
                layout: strings.layout,
                flatten: flatten.flatten,
                equals: input.plan.dynamicValues.strictEqStrings ? equality!.equals : undefined,
              }
            : undefined,
        )
      : undefined;
    number = Object.freeze({
      flatten,
      scanner,
      values,
      dependencies,
      ...(booleanBoxes ? { booleanBoxes } : {}),
      ...(booleans ? { booleans } : {}),
      ...(dynamicValues ? { dynamicValues } : {}),
    });
  }
  const output =
    input.plan.output && input.outputRequirements && flatten
      ? reserveNativeStringOutputResources(tx, input.outputRequirements, input.plan.output, { strings, flatten })
      : undefined;
  const pack = Object.freeze({
    strings,
    ...(flatten ? { flatten } : {}),
    ...(number ? { number } : {}),
    ...(equality ? { equality } : {}),
    ...(output ? { output } : {}),
    ...(regexp ? { regexp } : {}),
  });
  const census = nativeStringLiteralReservationInventory(tx, strings);
  const rows: NativeStringValueResourceRow[] = [];
  const type = (reservation: TypeReservation) =>
    rows.push(Object.freeze({ key: reservation.key, space: "type", reservation }));
  const global = (reservation: GlobalReservation) =>
    rows.push(Object.freeze({ key: reservation.key, space: "global", reservation }));
  const fn = (reservation: FunctionReservation) =>
    rows.push(Object.freeze({ key: reservation.key, space: "function", reservation }));
  census.typePack.types.forEach(type);
  census.globals.forEach((row) => global(row.global));
  census.functions.forEach((row) => {
    fn(row.function);
    global(row.flatGlobal);
  });
  if (regexp) {
    type(regexp.words);
    type(regexp.literals.carrier);
    fn(regexp.literals.matcher);
    regexp.literals.slots.forEach((token) => (token.kind === "global" ? global(token) : fn(token)));
  }

  if (flatten) {
    type(flatten.worklist);
    fn(flatten.copyTree);
    if (flatten.utf8Decoder) fn(flatten.utf8Decoder);
    fn(flatten.flatten);
    fn(flatten.nonFlat);
  }
  if (equality) [equality.equals, equality.rest].forEach(fn);
  if (number) {
    fn(number.scanner.toNumber);
    const { types, powers, functions } = number.scanner.decimal;
    Object.values(types).forEach(type);
    global(powers);
    Object.values(functions).forEach(fn);
    type(number.values.types.anyValue);
    global(number.values.globals.undefined);
    type(number.values.types.boxedNumber);
    type(number.values.types.boxedBoolean);
    fn(number.values.functions.boxNumber);
    fn(number.values.functions.unboxNumber);
    fn(number.values.functions.isNumber);
    fn(number.values.functions.unboxNumberRest);
    if (number.booleanBoxes) {
      fn(number.booleanBoxes.boxBoolean);
      number.booleanBoxes.globals.forEach(global);
    }
    if (number.booleans) {
      fn(number.booleans.isBoolean);
      fn(number.booleans.unboxBoolean);
    }
    if (number.dynamicValues)
      Object.values(number.dynamicValues).forEach((token) => (token.kind === "global" ? global(token) : fn(token)));
  }
  if (output) {
    for (const row of nativeStringOutputReservationInventory(tx, output, input.plan.output!)) {
      if (row.kind === "type") type(row);
      else if (row.kind === "global") global(row);
      else fn(row);
    }
  }
  // Producers own the captured tokens; recipe order must not be reconstructed
  // by grouping all globals before all materializers (which loses interleaving).
  const byKey = new Map(rows.map((row) => [row.key, row]));
  if (byKey.size !== rows.length || rows.length !== input.plan.declarations.length)
    fail("missing, duplicate or extra captured resource");
  for (const declaration of input.plan.declarations) {
    const row = byKey.get(declaration.key);
    if (!row || row.space !== declaration.space) fail("captured resource does not match declared key/space");
  }
  const orderedRows = input.plan.reservationSteps.flatMap((step) =>
    step.kind === "reserve" ? [byKey.get(step.resourceKey) ?? fail("missing declared reservation")] : [],
  );
  if (orderedRows.length !== rows.length || new Set(orderedRows).size !== rows.length)
    fail("reservation steps do not cover the captured population exactly once");
  owners.set(pack, {
    input: Object.freeze({ ...input }),
    literalIndex: planIssuedForInput(input).literalIndex,
    rows: Object.freeze(orderedRows),
    filled: false,
  });
  return pack;
}
/** `_tx` keeps the sibling `*ReservationInventory` signature until #7380 step 5b makes those field reads as well. */
export function nativeStringValueReservationInventory(
  _tx: PhysicalModuleReservations,
  pack: NativeStringValueReservations,
): readonly NativeStringValueResourceRow[] {
  return ownerFor(pack).rows;
}
/**
 * The realm supplies native object roots for equality and the function test, plus BigInt carriers.
 */
export function fillNativeStringValueResources(
  tx: PhysicalModuleReservations,
  pack: NativeStringValueReservations,
  realm:
    | {
        readonly closures: { readonly root: TypeReservation };
        readonly ordinaryObject: TypeReservation;
        readonly bigints: NativeBigIntReservations;
        readonly sourceObjects: readonly { readonly feature: string; readonly token: FunctionReservation }[];
        readonly errorMakers: readonly FunctionReservation[];
      }
    | undefined,
  module?: {
    types: TypeDef[];
    literalStringEquality?: LiteralStringEqualitySlots;
    copyingConcat?: CopyingConcatSlots;
    programTexts?: ProgramTextSlots;
  },
  options?: { readonly mapTruthinessSites?: boolean },
): void {
  const owner = ownerFor(pack);
  if (owner.filled) fail("duplicate native string value fill");
  fillNativeStringLiteralResources(tx, pack.strings);
  pack.regexp?.literals.fill((source) => nativeStringLiteralInstrs(tx, pack.strings, source));
  if (pack.flatten) fillNativeStringFlattenResources(tx, pack.flatten);
  if (pack.number) {
    fillNativeStringNumberResources(tx, pack.number.scanner);
    fillNativeValueResources(tx, pack.number.values, {
      strings: { kind: "native-string", stringPack: pack.strings, scanner: pack.number.scanner },
    });
    if (pack.number.booleanBoxes) fillNativeBooleanBoxResources(tx, pack.number.booleanBoxes);
    if (pack.number.booleans) fillNativeBooleanResources(tx, pack.number.booleans);
    if (pack.number.dynamicValues)
      fillNativeDynamicValueResources(
        tx,
        pack.number.dynamicValues,
        realm?.closures.root,
        realm?.bigints,
        realm?.ordinaryObject,
      );
  }
  if (pack.equality) fillNativeStringEqualityResources(tx, pack.equality);
  if (pack.output) fillNativeStringOutputResources(tx, pack.output);
  if (module) {
    const keeper = realm?.sourceObjects.find(({ feature }) => feature === "js.object.init-source-function");
    module.programTexts = {
      oversized: oversizedNativeTexts(tx, pack.strings),
      keepSourceText: keeper?.token.handle,
      makeError: realm?.errorMakers.map(({ handle }) => handle) ?? [],
    };
    if (pack.output) module.copyingConcat = copyingConcatSlots(tx, pack.output);
    const strictEq = pack.number?.dynamicValues?.strictEq;
    if (owner.input.plan.dynamicValues?.strictEqStrings && strictEq && pack.equality) {
      module.literalStringEquality = {
        strictEq: strictEq.handle,
        equals: pack.equality.equals.handle,
        string: pack.strings.layout.anyStrTypeIdx,
        hashedString: pack.strings.layout.hashedStrTypeIdx,
      };
    }
    if (options?.mapTruthinessSites && pack.number?.dynamicValues?.toBoolean)
      recordTruthinessCarrier(module.types, {
        check: pack.number.dynamicValues.toBoolean.handle,
        boxedBoolean: pack.number.values.types.boxedBoolean.typeIndex,
        anyValue: pack.number.values.types.anyValue.typeIndex,
        undefinedOnly: preparedTruthLayout.undefinedOnly,
        ordinaryObject: pack.number.dynamicValues.emulatesUndefined ? undefined : realm?.ordinaryObject.typeIndex,
      });
  }
  owner.filled = true;
}
export function publishNativeStringValueOutput(
  tx: PhysicalModuleReservations,
  pack: NativeStringValueReservations,
): void {
  requireCompletedNativeStringValues(tx, pack);
  if (pack.output) publishNativeStringOutput(tx, pack.output);
  if (pack.number?.dynamicValues) publishNativeDynamicValues(tx, pack.number.dynamicValues);
}
/** The exports {@link publishNativeStringValueOutput} defines for `setup`; the formatter's layout publishes none. */
export function nativePublishedExportNames(
  setup: { readonly resources: NativeStringValuePhysicalPlan | NativeNumberFormatStringLayoutPlan } | undefined,
): readonly string[] {
  const plan = setup?.resources;
  if (plan === undefined || plan.mode === "formatter-layout") return [];
  return [
    ...(plan.output?.stdout ? ["__stdout_prepare", "__stdout_char"] : []),
    ...(plan.dynamicValues?.unsupportedAt ? [UNSUPPORTED_SITE] : []),
  ];
}
/** Completion of the whole pack. Not for the emit path: its cost grows with the pack (#7702). */
export function requireCompletedNativeStringValues(
  tx: PhysicalModuleReservations,
  pack: NativeStringValueReservations,
): NativeStringValueReservations {
  const owner = ownerFor(pack);
  if (!owner.filled) fail("incomplete native string value resources");
  requireCompletedNativeStringLiterals(tx, pack.strings);
  if (pack.regexp) {
    tx.assertCompletedReservation(pack.regexp.literals.matcher);
    pack.regexp.literals.slots.forEach((token) => tx.assertCompletedReservation(token));
  }

  if (pack.flatten) requireCompletedNativeStringFlatten(tx, pack.flatten, pack.strings);
  if (pack.equality) requireCompletedNativeStringEquality(tx, pack.equality, pack.strings);
  if (pack.output) requireCompletedNativeStringOutput(tx, pack.output);
  if (pack.number) {
    if (!owner.input.valueRequirements) fail("number resources lost their issued value requirements");
    requireCompletedNativeStringNumber(tx, pack.number.scanner, owner.input.valueRequirements!, pack.strings);
    requireCompletedNativeValues(tx, pack.number.values, owner.input.valueRequirements, {
      strings: { kind: "native-string", stringPack: pack.strings, scanner: pack.number.scanner },
    });
    if (pack.number.booleanBoxes)
      requireCompletedNativeBooleanBoxes(
        tx,
        pack.number.booleanBoxes,
        pack.number.values,
        owner.input.valueRequirements,
        pack.number.dependencies,
      );
    if (pack.number.dynamicValues) requireCompletedNativeDynamicValues(tx, pack.number.dynamicValues);
    if (pack.number.booleans)
      requireCompletedNativeBooleans(
        tx,
        pack.number.booleans,
        pack.number.values,
        owner.input.valueRequirements,
        pack.number.dependencies,
      );
  }
  for (const row of owner.rows) tx.assertPhysicalIndexToken(row.reservation);
  return pack;
}
export function emitPreparedNativeStringLiteral(
  tx: PhysicalModuleReservations,
  pack: NativeStringValueReservations,
  ownerUnitId: IrUnitId,
  value: string,
  alloc?: AllocSiteId,
  storage?: IrGlobalRef,
  materializer?: IrFuncRef,
): readonly NeutralInstr[] {
  const owner = ownerFor(pack);
  const requested = tuple(ownerUnitId, value, alloc, storage, materializer);
  const { demands, plan } = owner.input;
  const index = owner.literalIndex
    .get(ownerUnitId)
    ?.get(value)
    ?.find((offset) => sameDemandTuple(demands, plan.literalUses[offset]!.demandIndex, requested));
  if (index === undefined) fail("literal tuple is outside the closed projection plan");
  const binding = pack.strings.literals[index]!;
  return binding.kind === "global"
    ? [{ op: "global.get", index: tx.physicalIndex(binding.global) }]
    : [{ op: "call", funcIdx: binding.function.handle }];
}

/** (#7354 Str) `string.len` reads the carrier field the selected `js.string.len` provider names. */
function emitPreparedNativeStringLength(pack: NativeStringValueReservations): readonly LoweredInstr[] {
  const field = preparedStringLenProvider(ownerFor(pack).input.demands.projection.prepared);
  if (field?.arm !== "native") fail("string.len has no selected carrier field");
  return [{ op: "record.get", type: pack.strings.layout.anyStrTypeIdx, field: field.fieldIndex }];
}

/**
 * The string operations of one owner's body, realised on the pack's native resources. The bodies the consumer lowers
 * are the census the plan was made from, so an operation is not re-checked against that census (#7702); only a
 * literal selects among resources. `string.eq` calls the equality resource, which the plan selects for every
 * executable `string.eq`. Concat exists only with an output resource, and the planner refuses a mode other than
 * immutable.
 */
export function preparedNativeStringResolver(
  tx: PhysicalModuleReservations,
  pack: NativeStringValueReservations,
  ownerUnitId: IrUnitId,
): {
  readonly emitStringConst: (
    value: string,
    alloc?: AllocSiteId,
    storage?: IrGlobalRef,
    materializer?: IrFuncRef,
  ) => readonly NeutralInstr[];
  readonly emitStringConcat?: () => readonly NeutralInstr[];
  readonly emitStringEquals: () => readonly NeutralInstr[];
  readonly emitStringLen: () => readonly LoweredInstr[];
} {
  const { output, equality } = pack;
  return {
    emitStringConst: (value, alloc, storage, materializer) =>
      emitPreparedNativeStringLiteral(tx, pack, ownerUnitId, value, alloc, storage, materializer),
    ...(output ? { emitStringConcat: () => [{ op: "call", funcIdx: output.concat.handle }] } : {}),
    emitStringEquals: () => [{ op: "call", funcIdx: equality!.equals.handle }],
    emitStringLen: () => emitPreparedNativeStringLength(pack),
  };
}
