// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NativeStringValueDemands } from "../../../ir/program/native-string-value-demands.js";
import { PreparedIrProgramInvariantError } from "../../../ir/program/errors.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { NativeErrorReservations } from "../resources/native-errors.js";
import type { NativeFrameCommonDependencies } from "../resources/native-frame-resources.js";
import type { NativeDynamicValueReservations } from "../resources/native-dynamic-values.js";
import {
  nativeStringLiteralInstrs,
  type NativeStringLiteralReservations,
} from "../resources/native-string-literals.js";
import type { NativeValueReservations } from "../resources/native-values.js";
import type { NativeGeneratorFrameDependencies } from "../resources/prepared-native-generator-frame.js";

/** The lane's string and value reservations a generator frame binds (`NativeStringValueReservations` has them). */
export interface GeneratorFrameLane {
  readonly strings: NativeStringLiteralReservations;
  readonly number?: {
    readonly values: NativeValueReservations;
    readonly dynamicValues?: NativeDynamicValueReservations;
  };
}

/** §27.5.3.3 GeneratorValidate: the TypeError message of a resume while the generator is executing. */
export const GENERATOR_RUNNING_MESSAGE = "Generator is already running";

/**
 * (#7874) Whether the projection holds a native generator frame. Each frame binds the lane's own number boxes and
 * `undefined` (below), which the lane otherwise reserves only for a body that uses them, and the message above.
 */
export function demandsGeneratorFrames(demands: NativeStringValueDemands): boolean {
  return demands.owners.some((owner) => owner.projectedFunction.asyncPlan?.kind === "generator");
}

/**
 * (#7874) What a native generator frame binds beside its own calls: as bridges the lane's one `__box_number`,
 * `__unbox_number` and `__js_undefined`, so a value the frame hands out is the value body code tests (#7886 finding
 * 8), and for a re-entrant resume the invocation substrate's TypeError constructor with {@link GENERATOR_RUNNING_MESSAGE}.
 */
export function nativeGeneratorFrameDependencies(
  tx: PhysicalModuleReservations,
  lane: GeneratorFrameLane,
  errors: NativeErrorReservations,
  generators: NativeGeneratorFrameDependencies["generators"],
  common: Pick<NativeFrameCommonDependencies, "tag" | "calls" | "assertAccepted">,
): NativeGeneratorFrameDependencies {
  const undefinedValue = lane.number?.dynamicValues?.undefinedValue;
  if (!lane.number || !undefinedValue)
    throw new PreparedIrProgramInvariantError("emission-failed", "generator frame bridges were not demanded");
  const { boxNumber, unboxNumber } = lane.number.values.functions;
  return {
    ...common,
    generators,
    bridges: new Map([
      ["number.box", boxNumber],
      ["number.unbox", unboxNumber],
      ["async.value.undefined", undefinedValue],
    ]),
    typeError: {
      construct: errors.newTypeError,
      message: [
        ...nativeStringLiteralInstrs(tx, lane.strings, GENERATOR_RUNNING_MESSAGE),
        { op: "extern.convert_any" },
      ],
    },
  };
}
