// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8565) DisposableStack and (#8898) AsyncDisposableStack (explicit resource management, §27.4, §27.5): the names of
 * each, its prototype's methods with their `length` and the abstract operations they perform, and its `disposed` getter.
 * The catalog's rows (`native-realm-catalog.ts`, `disposableStackRows`) read this one table; every method has its
 * algorithm in `dynamic-disposable-stacks.ts`.
 */
import type { RealmMethod } from "./realm-method.js";

const SLOT = "RequireInternalSlot";
const ADD = [SLOT, "AddDisposableResource"];

/** The stack `name`, whose method `disposer` disposes its resources; its prototype's method at `@@symbol` is the same. */
function disposableStack<
  const Name extends string,
  const Disposer extends string,
  const DisposerSymbol extends "dispose" | "asyncDispose",
  const Create extends string,
>(name: Name, disposer: Disposer, symbol: DisposerSymbol, create: Create) {
  const prototype = `${name}.prototype` as const;
  const rows = [
    ["adopt", 2, ADD],
    ["defer", 1, ADD],
    [disposer, 0, [SLOT, "DisposeResources"]],
    ["move", 0, [SLOT, "OrdinaryCreateFromConstructor"]],
    ["use", 1, ADD],
  ] as const satisfies readonly RealmMethod[];
  return Object.freeze({
    name,
    prototype,
    disposer,
    symbol,
    /** The contract that creates one. */
    create,
    /** The catalog id of the `disposed` getter. */
    getter: `%get ${prototype}.disposed%`,
    methods: rows.map(([method]) => method),
    /** The catalog's rows of the methods. */
    rows,
  });
}

/** The stacks by the realm family that holds each, which is also the name of its brand (`REALM_BRAND`). */
export const DISPOSABLE_STACKS = Object.freeze({
  disposableStack: disposableStack("DisposableStack", "dispose", "dispose", "js.object.create-disposable-stack"),
  asyncDisposableStack: disposableStack(
    "AsyncDisposableStack",
    "disposeAsync",
    "asyncDispose",
    "js.object.create-async-disposable-stack",
  ),
});
export type DisposableStackFamily = keyof typeof DISPOSABLE_STACKS;
export type DisposableStackMethod = (typeof DISPOSABLE_STACKS)[DisposableStackFamily]["methods"][number];
export type DisposableStackName = (typeof DISPOSABLE_STACKS)[DisposableStackFamily]["name"];
export const DISPOSABLE_STACK_FAMILIES = Object.keys(DISPOSABLE_STACKS) as readonly DisposableStackFamily[];
