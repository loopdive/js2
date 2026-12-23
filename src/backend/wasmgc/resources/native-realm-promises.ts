// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8071) The realm's promises and job queue (§27.2, §9.5): the promise carrier, a subtype of the ordinary object with
 * the private slots of `realm-promise-bodies.ts`, the queue's global, (#8846) the global of the agent's waiters, and the
 * contracts' rows of the source objects ({@link PROMISE_ROWS}).
 */
import {
  buildAgentWaiters,
  buildEnqueueJob,
  buildPromiseClaim,
  buildPromiseCreate,
  buildPromiseRecordSet,
  buildPromiseReact,
  buildPromiseResult,
  buildPromiseSettle,
  buildPromiseState,
  buildTakeJobs,
  type PromiseOperands,
} from "../../../runtime/wasmgc/values/realm-promise-bodies.js";
import type {
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";
import { reserveSlotCarrier } from "./native-slot-carriers.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;
const PROMISE_PROTOTYPE_ID = "%Promise.prototype%";

const WAITERS = "js.object.agent-waiters";

/**
 * The promise carrier over the extensible ordinary `object`, the job queue's global and, where `features` use them, the
 * agent's waiters'.
 */
export function reserveNativeRealmPromises(
  tx: PhysicalModuleReservations,
  key: string,
  object: TypeReservation,
  features: readonly string[],
) {
  const carrier = reserveSlotCarrier(tx, key, "$RealmPromise", object, [
    { name: "[[PromiseState]]", type: I32, mutable: true },
    { name: "[[PromiseResult]]", type: EXT, mutable: true },
    { name: "[[PromiseReactions]]", type: EXT, mutable: true },
  ]);
  const queue = tx.reserveGlobal(`${key}:queue`, "__realm_jobs", EXT, true);
  const waiters = features.includes(WAITERS)
    ? tx.reserveGlobal(`${key}:waiters`, "__agent_waiters", EXT, true)
    : undefined;
  const globals = waiters ? [queue, waiters] : [queue];
  return Object.freeze({
    carrier,
    queue,
    waiters,
    globals,
    fill: (): void => globals.forEach((global) => tx.fillGlobal(global, [{ op: "ref.null.extern" }])),
  });
}
export type NativeRealmPromises = ReturnType<typeof reserveNativeRealmPromises>;

/** What the promise rows read of the source objects' dependencies. */
export interface PromiseDependencies {
  /** Where the realm holds promises: their carrier, their queue and the agent's waiters. */
  readonly promises?: {
    readonly carrier: TypeReservation;
    readonly queue: GlobalReservation;
    readonly waiters?: GlobalReservation;
  };
  readonly layouts: NativeObjectLayoutReservations;
  readonly kernel: NativeBuiltinFunctionReservations;
}

function promises({ promises }: PromiseDependencies) {
  if (!promises) throw new Error("native realm promises: missing promise storage");
  return promises;
}

function operands(dependencies: PromiseDependencies, tx: PhysicalModuleReservations): PromiseOperands {
  const d = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
  return {
    promiseTypeIdx: tx.physicalIndex(promises(dependencies).carrier),
    firstSlot: d.firstSlot,
    objectTypeIdx: dependencies.layouts.object.typeIndex,
    mapTypeIdx: dependencies.layouts.propMap.typeIndex,
    vectorTypeIdx: d.vectorTypeIdx,
    vectorArrayTypeIdx: d.vectorArrayTypeIdx,
    newVector: d.newVector,
    push: d.push,
  };
}

/** The rows of the promises' contracts, the job queue's and the agent's waiters'. */
export const PROMISE_ROWS = {
  "js.object.create-promise": {
    signature: { params: [], results: [EXT] },
    body: (dependencies: PromiseDependencies, tx: PhysicalModuleReservations) => {
      const { objects, initializer } = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
      const prototype = objects.find(({ id }) => id === PROMISE_PROTOTYPE_ID);
      if (!prototype) throw new Error("native realm promises: missing %Promise.prototype%");
      return buildPromiseCreate(operands(dependencies, tx), [
        { op: "call", funcIdx: initializer },
        { op: "global.get", index: prototype.global },
      ]);
    },
  },
  "js.object.promise-state": {
    signature: { params: [EXT], results: [F64] },
    body: (dependencies: PromiseDependencies, tx: PhysicalModuleReservations) =>
      buildPromiseState(operands(dependencies, tx)),
  },
  "js.object.promise-result": {
    signature: { params: [EXT], results: [EXT] },
    body: (dependencies: PromiseDependencies, tx: PhysicalModuleReservations) =>
      buildPromiseResult(operands(dependencies, tx)),
  },
  "js.object.promise-settle": {
    signature: { params: [EXT, F64, EXT], results: [EXT] },
    body: (dependencies: PromiseDependencies, tx: PhysicalModuleReservations) =>
      buildPromiseSettle(operands(dependencies, tx)),
  },
  "js.object.promise-react": {
    signature: { params: [EXT, EXT], results: [] },
    body: (dependencies: PromiseDependencies, tx: PhysicalModuleReservations) =>
      buildPromiseReact(operands(dependencies, tx)),
  },
  "js.object.promise-claim": {
    signature: { params: [EXT], results: [I32] },
    body: (dependencies: PromiseDependencies, tx: PhysicalModuleReservations) =>
      buildPromiseClaim(operands(dependencies, tx)),
  },
  "js.object.promise-record-set": {
    signature: { params: [EXT, F64, EXT], results: [] },
    body: (dependencies: PromiseDependencies, tx: PhysicalModuleReservations) =>
      buildPromiseRecordSet(operands(dependencies, tx)),
  },
  "js.object.enqueue-job": {
    signature: { params: [EXT], results: [] },
    body: (dependencies: PromiseDependencies, tx: PhysicalModuleReservations) =>
      buildEnqueueJob(
        nativeBuiltinFunctionOperands(tx, dependencies.kernel),
        tx.physicalIndex(promises(dependencies).queue),
      ),
  },
  "js.object.take-jobs": {
    signature: { params: [], results: [EXT] },
    body: (dependencies: PromiseDependencies, tx: PhysicalModuleReservations) =>
      buildTakeJobs(tx.physicalIndex(promises(dependencies).queue)),
  },
  [WAITERS]: {
    signature: { params: [EXT], results: [EXT] },
    body: (dependencies: PromiseDependencies, tx: PhysicalModuleReservations) => {
      const { waiters } = promises(dependencies);
      if (!waiters) throw new Error("native realm promises: missing the agent's waiters");
      return buildAgentWaiters(tx.physicalIndex(waiters));
    },
  },
} as const;

/** Whether a realm that uses `features` holds promises: it calls one of {@link PROMISE_ROWS}' contracts. */
export const usesPromises = (features: readonly string[]): boolean =>
  features.some((feature) => Object.hasOwn(PROMISE_ROWS, feature));
