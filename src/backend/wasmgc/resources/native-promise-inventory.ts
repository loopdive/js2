// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { borrowsSameObjects } from "../../../ir/program/native-string-value-demands.js";
import { PreparedIrProgramInvariantError } from "../../../ir/program/errors.js";
import { freezePreparedIrValue, preparedIrDataMismatch } from "../../../ir/program/data.js";
import {
  assertNativePromiseSourceCensusIssued,
  type NativePromiseSourceCensus,
  type CarrierEvidence,
} from "../../../ir/program/native-promise-inventory.js";
import { assertNativeValueResourcePlanFor } from "../../../ir/program/native-value-resources.js";
import { assertNativeStringOutputRequirementsCurrent } from "../../../ir/program/native-string-output-requirements.js";
import {
  assertNativeStringValuePlanIssued,
  assertNativeStringValueReservationInput,
  type NativeStringValueReservationInput,
} from "../program/native-string-values.js";
import type { NativeStringValueDeclaration } from "../../../runtime/wasmgc/values/native-resource-declaration-types.js";

function invalid(detail: string): never {
  throw new PreparedIrProgramInvariantError("invalid-prepared-data", `native Promise inventory: ${detail}`);
}
function same(actual: unknown, expected: unknown, detail: string): void {
  if (preparedIrDataMismatch(actual, expected) !== undefined) invalid(detail);
}
export interface CarrierRow {
  readonly key: string;
  readonly declaration: Extract<NativeStringValueDeclaration, { readonly space: "type" }>;
  readonly evidence: readonly CarrierEvidence[];
}

export interface NativeCarrierProducerObservation {
  readonly kind: "native-string-values";
  readonly input: NativeStringValueReservationInput;
  readonly declarations: NativeStringValueReservationInput["plan"]["declarations"];
  readonly reservationSteps: NativeStringValueReservationInput["plan"]["reservationSteps"];
  readonly carriers: readonly CarrierRow[];
}
const observations = new WeakMap<
  NativeCarrierProducerObservation,
  {
    readonly source: NativePromiseSourceCensus;
    readonly snapshot: unknown;
    readonly plan: NativeStringValueReservationInput["plan"];
    readonly demands: NativeStringValueReservationInput["demands"];
  }
>();

/** Fixed, partial owner adapter. No configuration, reservation or executable authority is inferred. */
export function observeNativeStringValueProducer(
  source: NativePromiseSourceCensus,
  input: NativeStringValueReservationInput,
): NativeCarrierProducerObservation {
  assertNativePromiseSourceCensusIssued(source);
  const { program, projection, options } = source;
  const demands = input.demands,
    fresh = source.demands;
  same(demands, fresh, "stale or incomplete string source census");
  if (!borrowsSameObjects(fresh, demands)) invalid("detached borrowed string source");
  assertNativeStringValueReservationInput(input);
  assertNativeStringValuePlanIssued(input, options);
  if (input.plan.mode !== "literals") {
    if (!input.valueRequirements) invalid("missing value requirements");
    assertNativeValueResourcePlanFor(input.valueRequirements, program, projection, "native-string");
  } else if (input.valueRequirements !== undefined) invalid("unexpected native value requirements for literals mode");
  if (input.plan.output) {
    if (!input.outputRequirements) invalid("missing output requirements");
    assertNativeStringOutputRequirementsCurrent(input.outputRequirements);
    if (input.outputRequirements.demands !== demands) invalid("detached output demand association");
  } else if (input.outputRequirements !== undefined) invalid("unexpected output requirements");
  const carriers: CarrierRow[] = [];
  const keys = new Set<string>();
  input.plan.declarations.forEach((declaration, index) => {
    if (keys.has(declaration.key)) invalid("duplicate declaration ownership");
    keys.add(declaration.key);
    if (declaration.space === "type")
      carriers.push(
        Object.freeze({
          key: declaration.key,
          declaration,
          evidence: Object.freeze([Object.freeze({ kind: "recipe" as const, producer: 0, declaration: index })]),
        }),
      );
  });
  const observation = Object.freeze({
    kind: "native-string-values" as const,
    input,
    declarations: input.plan.declarations,
    reservationSteps: input.plan.reservationSteps,
    carriers: Object.freeze(carriers),
  });
  observations.set(observation, {
    source,
    snapshot: freezePreparedIrValue(input),
    plan: input.plan,
    demands: input.demands,
  });
  return observation;
}
