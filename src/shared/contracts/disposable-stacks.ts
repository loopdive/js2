// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8565) DisposableStack (explicit resource management, §27.4): the constructor (length 0), its prototype's methods,
 * each with its `length` and the abstract operations it performs, and the `disposed` getter. The catalog's rows
 * (`native-realm-catalog.ts`, `familyRows`) read this one table; every method has its algorithm in
 * `dynamic-disposable-stacks.ts`.
 */
import type { RealmMethod as Member } from "./realm-method.js";

export const DISPOSABLE_STACK = "DisposableStack";
export const DISPOSABLE_STACK_PROTOTYPE = `${DISPOSABLE_STACK}.prototype` as const;

const SLOT = "RequireInternalSlot";
const ADD = [SLOT, "AddDisposableResource"];

export const DISPOSABLE_STACK_METHODS = ["adopt", "defer", "dispose", "move", "use"] as const;
export type DisposableStackMethod = (typeof DISPOSABLE_STACK_METHODS)[number];
const METHOD_ROWS: Readonly<Record<DisposableStackMethod, readonly [length: number, requires: readonly string[]]>> = {
  adopt: [2, ADD],
  defer: [1, ADD],
  dispose: [0, [SLOT, "DisposeResources"]],
  move: [0, [SLOT, "OrdinaryCreateFromConstructor"]],
  use: [1, ADD],
};

export const DISPOSED_GETTER_ID = `%get ${DISPOSABLE_STACK_PROTOTYPE}.disposed%`;

/** The family's catalog arguments: name, `length`, the constructor's requirements, statics, methods, getters. */
export const DISPOSABLE_STACK_FAMILY = Object.freeze([
  DISPOSABLE_STACK,
  0,
  ["OrdinaryCreateFromConstructor", "NewDisposeCapability"],
  [] as readonly Member[],
  DISPOSABLE_STACK_METHODS.map((name): Member => [name, ...METHOD_ROWS[name]]),
  [["disposed", DISPOSED_GETTER_ID, [SLOT]]] as const,
] as const);
