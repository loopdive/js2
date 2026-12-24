// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8973) The end of a scope with an `await using` on the Prepared path (`dynamic/dynamic-disposal.ts`): DisposeResources
// run by the scope's own frame, which awaits between the disposals. The resources are the list `program/dynamic-dispose.ts`
// builds.
import { IR_DYN_SUPPRESSED_ERROR, RESOURCE } from "../../shared/contracts/dynamic-disposal-helper.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import { IR_CLOSURE_ARGUMENT, irClosureMethodReference } from "../core/closure-invocation-callables.js";
import { irDynamic, irVal, type IrValueId } from "../nodes.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import type { EmitAwait } from "./async-iteration.js";

const I32 = irVal({ kind: "i32" });
const F64 = irVal({ kind: "f64" });
const EXTERNREF = irVal({ kind: "externref" });

/** What the disposals of one scope are written with. */
function disposalParts(builder: IrFunctionBuilder, emitAwait: EmitAwait) {
  const flag = (name: string) => {
    const slot = builder.declareSlot(name, { kind: "i32" });
    return {
      set: (value: 0 | 1): void => builder.emitSlotWrite(slot, builder.emitConst({ kind: "i32", value }, I32)),
      read: (): IrValueId => builder.emitSlotRead(slot),
    };
  };
  return {
    builder,
    emitAwait,
    awaitUndefined: (): void => void emitAwait(builder.emitDynUndefined(JS_TAG_IDS.Undefined)),
    threw: flag("__disposal_threw"),
    needsAwait: flag("__disposal_needs_await"),
    hasAwaited: flag("__disposal_has_awaited"),
    errorSlot: builder.declareSlot("__disposal_error", { kind: "externref" }),
    either: (cond: IrValueId, then: () => void, otherwise: () => void = () => {}): void =>
      builder.emitIfStmt({ cond, then: builder.collectBodyInstrs(then), else: builder.collectBodyInstrs(otherwise) }),
    trying: (run: () => void, caught: (error: IrValueId) => void): void => {
      const payloadSlot = builder.declareSlot("__disposal_caught", { kind: "externref" });
      const body = builder.collectBodyInstrs(run);
      const handler = builder.collectBodyInstrs(() => caught(builder.emitSlotReadAs(payloadSlot, irDynamic())));
      builder.emitTry({ body, catchClause: { payloadSlot, body: handler } });
    },
  };
}
type DisposalParts = ReturnType<typeof disposalParts>;

/** Make `error` the completion: over a pending throw, a SuppressedError of both. */
function pend({ builder, either, threw, errorSlot }: DisposalParts, error: IrValueId): void {
  either(
    threw.read(),
    () => {
      const both = [error, builder.emitSlotReadAs(errorSlot, irDynamic())];
      builder.emitSlotWrite(errorSlot, builder.emitCall(irRuntimeFuncRef(IR_DYN_SUPPRESSED_ERROR), both, irDynamic()));
    },
    () => builder.emitSlotWrite(errorSlot, error),
  );
  threw.set(1);
}

/** The Await a resource of `null` or `undefined` owes, unless a disposal has awaited. */
function awaitOwed({ builder, either, needsAwait, hasAwaited, awaitUndefined }: DisposalParts): void {
  const owed = builder.emitBinary("i32.gt_s", needsAwait.read(), hasAwaited.read(), I32);
  either(owed, () => {
    needsAwait.set(0);
    awaitUndefined();
  });
}

const partOf = (builder: IrFunctionBuilder, resource: IrValueId, index: number): IrValueId => {
  const position = builder.emitConst({ kind: "f64", value: index }, F64);
  return builder.emitCall(irIntrinsicFuncRef(IR_CLOSURE_ARGUMENT), [resource, position], EXTERNREF)!;
};

/** Dispose of one `resource`, awaiting the answer of an async one. */
function dispose(parts: DisposalParts, resource: IrValueId): void {
  const { builder, either, trying, needsAwait, hasAwaited, emitAwait, awaitUndefined } = parts;
  const isNull = (index: number): IrValueId => builder.emitRefIsNull(partOf(builder, resource, index));
  const call = (): IrValueId => {
    const [self, method] = [RESOURCE.self, RESOURCE.method].map((index) => partOf(builder, resource, index));
    return builder.emitCall(irClosureMethodReference(0), [self!, method!], irDynamic())!;
  };
  const awaitAnswer = (): void => {
    const answer = call();
    hasAwaited.set(1);
    emitAwait(answer);
  };
  // The closure over a stand-in answers a promise, which a throw rejects: the frame awaits either way.
  const awaitStandIn = (): void => {
    hasAwaited.set(1);
    trying(call, (error) => {
      awaitUndefined();
      builder.emitThrow(error);
    });
    awaitUndefined();
  };
  const disposeAsync = (): void => either(isNull(RESOURCE.drops), awaitAnswer, awaitStandIn);
  either(
    isNull(RESOURCE.awaits),
    () => either(isNull(RESOURCE.method), () => needsAwait.set(1), disposeAsync),
    () => {
      awaitOwed(parts);
      call();
    },
  );
}

/** DisposeResources of the list in the slot `resources`, in the completion the parts hold, which it throws if it is one. */
function disposeResources(parts: DisposalParts, resources: number): void {
  const { builder, either, trying, threw, needsAwait, hasAwaited, errorSlot } = parts;
  needsAwait.set(0);
  hasAwaited.set(0);
  let condValue!: IrValueId;
  const cond = builder.collectBodyInstrs(() => {
    const done = builder.emitRefIsNull(builder.emitSlotRead(resources));
    condValue = builder.emitUnary("i32.eqz", done, I32);
  });
  const body = builder.collectBodyInstrs(() => {
    const resource = builder.emitSlotRead(resources);
    builder.emitSlotWrite(resources, partOf(builder, resource, RESOURCE.previous));
    trying(
      () => dispose(parts, resource),
      (error) => pend(parts, error),
    );
  });
  builder.emitWhileLoop({ cond, condValue, body });
  awaitOwed(parts);
  either(threw.read(), () => builder.emitThrow(builder.emitSlotReadAs(errorSlot, irDynamic())));
}

/**
 * Run `body`, then dispose of the resources in the slot `resources`, however it ends. A throw of `body` or of a disposal
 * is the scope's completion, and each later one a SuppressedError over it.
 */
export function disposingAsync(
  builder: IrFunctionBuilder,
  emitAwait: EmitAwait,
  resources: number,
  body: () => void,
): void {
  const parts = disposalParts(builder, emitAwait);
  const { threw, errorSlot } = parts;
  threw.set(0);
  // The frame joins only slots every path has written.
  builder.emitSlotWrite(errorSlot, builder.emitConst({ kind: "null", ty: EXTERNREF }, EXTERNREF));
  const run = builder.collectBodyInstrs(body);
  // A slot of its own: the frame hands a catch's payload slot to the catch, not on to the finally.
  const payloadSlot = builder.declareSlot("__disposal_body_error", { kind: "externref" });
  const caught = builder.collectBodyInstrs(() => {
    const error = builder.emitSlotReadAs(payloadSlot, irDynamic());
    builder.emitSlotWrite(errorSlot, error);
    threw.set(1);
    builder.emitThrow(error);
  });
  const finallyBody = builder.collectBodyInstrs(() => disposeResources(parts, resources));
  builder.emitTry({ body: run, catchClause: { payloadSlot, body: caught }, finallyBody });
}
