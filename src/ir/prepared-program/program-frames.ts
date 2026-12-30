// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// The resumable frames of one accepted physical plan as physical resources: a host async frame or (#7874) a native
// generator frame per owner, reserved with its struct and auxiliaries before the index space freezes, and filled in
// place of the owner's primary body.

import {
  nativeGeneratorFrameDependencies,
  type GeneratorFrameLane,
} from "../../backend/wasmgc/program/native-generator-frames.js";
import type { NativeErrorReservations } from "../../backend/wasmgc/resources/native-errors.js";
import type { NativeRealmGenerators } from "../../backend/wasmgc/resources/native-realm-generators.js";
import {
  fillPreparedAsyncFrame,
  reservePreparedAsyncFrame,
  type PreparedAsyncFrameReservations,
} from "../../backend/wasmgc/resources/prepared-async-frame.js";
import type { PreparedFrameReservations } from "../../backend/wasmgc/resources/prepared-frame-layout.js";
import {
  fillPreparedNativeGeneratorFrame,
  reservePreparedNativeGeneratorFrame,
  type PreparedGeneratorFrameReservations,
} from "../../backend/wasmgc/resources/prepared-native-generator-frame.js";
import { FRAME_AUXILIARIES } from "../../shared/contracts/frame-auxiliaries.js";
import type { IrBindingId, IrUnitId } from "../../shared/contracts/ir-identity.js";
import type { WasmFunction } from "../../wasm/model/module-records.js";
import type {
  CallableReservation,
  FunctionReservation,
  PhysicalModuleReservations,
  TagImportReservation,
  TagReservation,
  TypeReservation,
} from "../../wasm/physical/module-reservations.js";
import { irTypeBindingKey } from "../abi-bindings.js";
import { irCallableBindingKey } from "../callable-bindings.js";
import type { ConsumerReservation } from "./program-consumer.js";
import type { AsyncFrameSetup } from "../program/async-frame-setup.js";
import type { PreparedHostAsyncFramePlan } from "../program/prepared-async-frame-contracts.js";
import type { FrameAuxiliaries, FrameAuxiliaryKey } from "../program/prepared-async-frame-declarations.js";
import { emissionFailed } from "../program/errors.js";
import type { PreparedIrFunction } from "../runtime/contracts/prepared.js";

/** The consumer's resolver maps a frame's struct and auxiliaries join. */
interface FrameRegistries {
  readonly reservations: PhysicalModuleReservations;
  readonly functionsByKey: Map<string, CallableReservation>;
  readonly resourcesByBinding: Map<IrBindingId, ConsumerReservation>;
  readonly typesByKey: Map<string, TypeReservation>;
}

/** The reserved frames of a plan, by owner. */
export interface PreparedFrames {
  readonly async: ReadonlyMap<IrUnitId, PreparedAsyncFrameReservations>;
  readonly generator: ReadonlyMap<IrUnitId, PreparedGeneratorFrameReservations>;
}

/**
 * Reserve every frame of `setup` on its owner's primary slot and register its struct and its auxiliaries
 * (`FRAME_AUXILIARIES`, for either kind) with the resolver maps and the support functions.
 */
export function reservePreparedFrames(
  setup: AsyncFrameSetup | undefined,
  slots: ReadonlyMap<IrUnitId, FunctionReservation>,
  registries: FrameRegistries,
  supportFunctions: Map<WasmFunction, FunctionReservation>,
): PreparedFrames {
  const { reservations, functionsByKey, resourcesByBinding, typesByKey } = registries;
  const entry = (owner: IrUnitId): FunctionReservation =>
    slots.get(owner) ?? emissionFailed("frame has no reserved entry");
  const register = <K extends keyof typeof FRAME_AUXILIARIES>(
    kind: K,
    frame: Pick<PreparedHostAsyncFramePlan, "frame"> & { readonly auxiliaries: FrameAuxiliaries<K> },
    pack: PreparedFrameReservations<K>,
  ): void => {
    resourcesByBinding.set(frame.frame.entry.id, pack.frame);
    typesByKey.set(irTypeBindingKey(frame.frame.reference.binding), pack.frame);
    for (const { key } of FRAME_AUXILIARIES[kind]) {
      const role = key as FrameAuxiliaryKey<K>;
      const row = frame.auxiliaries[role];
      const token = pack[role];
      resourcesByBinding.set(row.bindingId, token);
      functionsByKey.set(irCallableBindingKey(row.reference.binding), token);
      supportFunctions.set(token.object, token);
    }
  };
  const async = new Map<IrUnitId, PreparedAsyncFrameReservations>();
  for (const frame of setup?.frames ?? []) {
    const pack = reservePreparedAsyncFrame(reservations, frame, entry(frame.owner));
    async.set(frame.owner, pack);
    register("async-function", frame, pack);
  }
  const generator = new Map<IrUnitId, PreparedGeneratorFrameReservations>();
  for (const { input, plan } of setup?.generators ?? []) {
    const pack = reservePreparedNativeGeneratorFrame(reservations, input, entry(plan.owner));
    generator.set(plan.owner, pack);
    register("generator", plan, pack);
  }
  return { async, generator };
}

/**
 * What a frame binds beside its own reservations; `lane`, `errors` and (#8038) the realm's `generators` are a native
 * generator frame's.
 */
export interface FrameFillContext {
  readonly reservations: PhysicalModuleReservations;
  readonly functionsByKey: ReadonlyMap<string, CallableReservation>;
  readonly exceptionTag: TagReservation | TagImportReservation | undefined;
  readonly lane: GeneratorFrameLane | undefined;
  readonly errors: NativeErrorReservations | undefined;
  readonly generators: NativeRealmGenerators | undefined;
  /** The acceptance check of the emission that owns `fn`. */
  assertAccepted(fn: PreparedIrFunction, index: number): void;
}

/** Bind the emission once. Only a frame owner needs the acceptance check for its position. */
export function preparedFrameFiller(frames: PreparedFrames, context: FrameFillContext) {
  if (!frames.async.size && !frames.generator.size) return;
  const { reservations, functionsByKey, exceptionTag, lane, errors, generators } = context;
  return (fn: PreparedIrFunction, index: number): boolean => {
    const asyncFrame = frames.async.get(fn.unitId);
    const generatorFrame = frames.generator.get(fn.unitId);
    if (!asyncFrame && !generatorFrame) return false;
    const assertAccepted = () => context.assertAccepted(fn, index);
    if (asyncFrame) {
      if (!exceptionTag) emissionFailed("async exception tag vanished");
      fillPreparedAsyncFrame(reservations, asyncFrame, fn, functionsByKey, exceptionTag, assertAccepted);
    } else if (generatorFrame) {
      if (!lane || !errors || !generators || exceptionTag?.kind !== "tag")
        emissionFailed("generator frame lost its lane, its errors, its realm or its exception tag");
      const calls = new Map(
        [...functionsByKey].filter((row): row is [string, FunctionReservation] => row[1].kind === "function"),
      );
      fillPreparedNativeGeneratorFrame(
        reservations,
        generatorFrame,
        nativeGeneratorFrameDependencies(reservations, lane, errors, generators, {
          tag: exceptionTag,
          calls,
          assertAccepted,
        }),
      );
    }
    return true;
  };
}
