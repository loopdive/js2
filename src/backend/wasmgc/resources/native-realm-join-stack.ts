// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9141) The realm's stack of running joins (`join-stack-bodies.ts`), in `native-realm-sum-precise.ts`' shape: its
 * frame type, its global and the two contracts over them, reserved only where the program joins.
 */
import type { OrdinaryObjectRuntimeFeature } from "../../../ir/runtime/contracts/manifest.js";
import {
  JOIN_FRAME,
  buildJoinEnterDefinition,
  buildJoinLeaveDefinition,
} from "../../../runtime/wasmgc/values/join-stack-bodies.js";
import type { PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";

/** The join stack a program that calls `features` needs; `undefined` where it never joins. */
export function reserveNativeRealmJoinStack(
  tx: PhysicalModuleReservations,
  key: string,
  features: readonly OrdinaryObjectRuntimeFeature[],
) {
  if (!features.includes("js.object.join-enter")) return undefined;
  const frame = tx.reserveSelfReferentialStructType(`${key}:frame`, JOIN_FRAME);
  const head = tx.reserveGlobal(`${key}:head`, "__join_stack", { kind: "ref_null", typeIdx: frame.typeIndex }, true);
  const enter = tx.reserveFunction(`${key}:enter`, "__join_enter", {
    params: [{ kind: "externref" }],
    results: [{ kind: "i32" }],
  });
  const leave = tx.reserveFunction(`${key}:leave`, "__join_leave", { params: [], results: [] });
  function fill(): void {
    const stack = { frame: frame.typeIndex, head: tx.physicalIndex(head) };
    tx.fillGlobal(head, [{ op: "object.null", type: frame.typeIndex }]);
    tx.fillFunction(enter, buildJoinEnterDefinition(stack));
    tx.fillFunction(leave, buildJoinLeaveDefinition(stack));
  }
  return Object.freeze({
    enter,
    leave,
    functions: Object.freeze([enter, leave]),
    types: Object.freeze([frame]),
    globals: Object.freeze([head]),
    fill,
  });
}

/** Where the program joins: its stack of running joins. */
export interface JoinStackDependencies {
  readonly joinStack?: NonNullable<ReturnType<typeof reserveNativeRealmJoinStack>>;
}

const row = (name: "enter" | "leave") => ({
  binds: ({ joinStack }: JoinStackDependencies) => {
    if (!joinStack) throw new Error("native realm joins: missing join stack");
    return joinStack[name];
  },
});
/** The rows of the join stack's contracts. */
export const JOIN_STACK_ROWS = {
  "js.object.join-enter": row("enter"),
  "js.object.join-leave": row("leave"),
} as const;
