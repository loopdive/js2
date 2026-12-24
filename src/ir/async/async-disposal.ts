// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8973) The end of a scope with an `await using` on the Prepared path (`dynamic/dynamic-disposal.ts`): DisposeResources
// run by the scope's own frame, which awaits between the disposals. The resources are the list `program/dynamic-dispose.ts`
// builds. (#8898) AsyncDisposableStack.prototype.disposeAsync is a coroutine the program holds once, whose scope is empty.
// That module's `disposeResources` is the same operation without awaits: a fix of one belongs in both.
import { IR_DYN_SUPPRESSED_ERROR, RESOURCE } from "../../shared/contracts/dynamic-disposal-helper.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irIntrinsicFuncRef, irRuntimeFuncRef } from "../callable-bindings.js";
import {
  IR_CLOSURE_APPLY_ARGUMENTS,
  IR_CLOSURE_ARGUMENT,
  IR_CLOSURE_ARGUMENTS,
  irClosureMethodReference,
} from "../core/closure-invocation-callables.js";
import { liftFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import { irDynamic, irVal, type IrFuncRef, type IrValueId } from "../nodes.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { awaitIn, eitherIn, flagIn, type EmitAwait } from "./frame-steps.js";
import { emitCoroutineStart } from "./generator-closures.js";

const I32 = irVal({ kind: "i32" });
const F64 = irVal({ kind: "f64" });
const EXTERNREF = irVal({ kind: "externref" });

/** Calls the disposer `method` of `resource` on `self`. */
type CallDisposer = (b: IrFunctionBuilder, method: IrValueId, self: IrValueId, resource: IrValueId) => IrValueId;
/** A scope's resources take no arguments. */
const callWithoutArguments: CallDisposer = (b, method, self) =>
  b.emitCall(irClosureMethodReference(0), [self, method], irDynamic())!;
/** `AsyncDisposableStack.prototype.adopt` keeps its value in the resource as the argument. */
const callWithItsArguments: CallDisposer = (b, method, self, resource) => {
  const start = b.emitConst({ kind: "f64", value: RESOURCE.asyncArguments }, F64);
  const none = b.emitConst({ kind: "null", ty: EXTERNREF }, EXTERNREF);
  const list = b.emitCall(irIntrinsicFuncRef(IR_CLOSURE_ARGUMENTS), [resource, start, none], EXTERNREF)!;
  return b.emitCall(irIntrinsicFuncRef(IR_CLOSURE_APPLY_ARGUMENTS), [method, self, list], irDynamic())!;
};

/** What the disposals of one scope are written with. */
function disposalParts(builder: IrFunctionBuilder, emitAwait: EmitAwait, callDisposer: CallDisposer) {
  return {
    builder,
    emitAwait,
    callDisposer,
    awaitUndefined: (): void => void emitAwait(builder.emitDynUndefined(JS_TAG_IDS.Undefined)),
    threw: flagIn(builder, "__disposal_threw"),
    needsAwait: flagIn(builder, "__disposal_needs_await"),
    hasAwaited: flagIn(builder, "__disposal_has_awaited"),
    errorSlot: builder.declareSlot("__disposal_error", { kind: "externref" }),
    either: eitherIn(builder),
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
  const owed = builder.emitBinary("i32.and", needsAwait.read(), hasAwaited.isClear(), I32);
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
    return parts.callDisposer(builder, method!, self!, resource);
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
  callDisposer = callWithoutArguments,
): void {
  const parts = disposalParts(builder, emitAwait, callDisposer);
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

/** Lift the coroutine of `disposeAsync` into `host`, whose promise is its answer: `IR_DYN_DISPOSE_ASYNC(resources)`. */
export const liftDisposeAsync = (host: LiftedFunctionHost): IrFuncRef =>
  liftFunction(host, "__dispose_async", [["resources", irDynamic()]], [irDynamic()], (builder, [resources]) => {
    builder.setFuncKind("generator");
    emitCoroutineStart(builder);
    const slot = builder.declareSlot("__resources", { kind: "externref" });
    builder.emitSlotWrite(slot, resources!);
    disposingAsync(builder, awaitIn({ builder }), slot, () => {}, callWithItsArguments);
    return [builder.emitDynUndefined(JS_TAG_IDS.Undefined)];
  });
