// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8415) Array.fromAsync (§23.1.2.1) on the Prepared path: the abstract closure `fromAsync` it runs is an async
// function's body, so a program holds it as one coroutine (`generator-closures.ts`) that `Array.fromAsync` starts
// (`program/dynamic-array-from-async.ts`). Its frame iterates as a `for await` does (`async-iteration.ts`), and takes
// every other step from Array.from.
import {
  IR_DYN_ARRAY_FROM_CREATE,
  IR_DYN_ARRAY_FROM_DEFINE,
  IR_DYN_ARRAY_FROM_GET,
  IR_DYN_ARRAY_FROM_MAPS,
  IR_DYN_ARRAY_FROM_SET_LENGTH,
} from "../../shared/contracts/array-from-async-helper.js";
import { IR_DYN_ASYNC_ITERATOR_OR_ARRAY_LIKE } from "../../shared/contracts/dynamic-async-iteration-helper.js";
import { IR_DYN_LENGTH_OF_ARRAY_LIKE } from "../../shared/contracts/dynamic-for-of-helper.js";
import type { IrFunctionBuilder } from "../builder.js";
import { irRuntimeFuncRef } from "../callable-bindings.js";
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import { liftFunction, type LiftedFunctionHost } from "../functions/lifted-helper-function.js";
import { irDynamic, irVal, type IrFuncRef, type IrType, type IrValueId } from "../nodes.js";
import { irBool } from "../numeric/boolean-brand.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { openAsyncIteration, runAsyncIteration } from "./async-iteration.js";
import { emitCoroutineStart } from "./generator-closures.js";

const DYNAMIC = irDynamic();
const F64 = irVal({ kind: "f64" });
const PARAMETERS = ["target", "items", "mapfn", "thisArg"] as const;

/** Lift the coroutine into `host`. */
export const liftArrayFromAsync = (host: LiftedFunctionHost): IrFuncRef =>
  liftFunction(
    host,
    "__array_from_async",
    PARAMETERS.map((name) => [name, DYNAMIC] as const),
    [DYNAMIC],
    (builder, args) => {
      builder.setFuncKind("generator");
      emitCoroutineStart(builder);
      return [fromAsync(builder, args as [IrValueId, IrValueId, IrValueId, IrValueId])];
    },
  );

/** Step 3: a `mapfn` that is no function, then the elements of an iterable or of an array-like. */
function fromAsync(
  builder: IrFunctionBuilder,
  [target, items, mapfn, thisArg]: readonly [IrValueId, IrValueId, IrValueId, IrValueId],
): IrValueId {
  const ask = (symbol: string, args: readonly IrValueId[], type: IrType): IrValueId =>
    builder.emitCall(irRuntimeFuncRef(symbol), args, type)!;
  const emitAwait = (value: IrValueId): IrValueId => builder.emitGenYield(value);
  const result = builder.declareSlot("__from_result", { kind: "externref" });
  const mapped = builder.declareSlot("__from_mapped", { kind: "externref" });
  const count = builder.declareSlot("__from_count", { kind: "f64" });
  const index = (): IrValueId => builder.emitSlotRead(count);
  const array = (): IrValueId => builder.emitSlotReadAs(result, DYNAMIC);
  const maps = ask(IR_DYN_ARRAY_FROM_MAPS, [mapfn], irBool());

  /** `value`, mapped with an await of the answer, defined as the next element. */
  const append = (value: IrValueId): void => {
    builder.emitSlotWrite(mapped, value);
    const map = builder.collectBodyInstrs(() => {
      const args = [thisArg, mapfn, value, builder.emitBox(index(), irDynamic(JS_TAG_IDS.NumberF64))];
      builder.emitSlotWrite(mapped, emitAwait(builder.emitCall(irClosureMethodReference(2), args, DYNAMIC)!));
    });
    builder.emitIfStmt({ cond: maps, then: map, else: [] });
    const defined = [array(), index(), builder.emitSlotReadAs(mapped, DYNAMIC)];
    builder.emitCall(irRuntimeFuncRef(IR_DYN_ARRAY_FROM_DEFINE), defined, null);
    builder.emitSlotWrite(
      count,
      builder.emitBinary("f64.add", index(), builder.emitConst({ kind: "f64", value: 1 }, F64), F64),
    );
  };
  /** The result constructed with `args`, an element per `value` while `proceeds`, and its `length`. */
  const collect = (args: readonly IrValueId[], proceeds: () => IrValueId, value: () => IrValueId): void => {
    builder.emitSlotWrite(result, ask(IR_DYN_ARRAY_FROM_CREATE, [target, ...args], DYNAMIC));
    let condValue!: IrValueId;
    const cond = builder.collectBodyInstrs(() => {
      condValue = proceeds();
    });
    builder.emitWhileLoop({ cond, condValue, body: builder.collectBodyInstrs(() => append(value())) });
    builder.emitCall(irRuntimeFuncRef(IR_DYN_ARRAY_FROM_SET_LENGTH), [array(), index()], null);
  };

  builder.emitSlotWrite(count, builder.emitConst({ kind: "f64", value: 0 }, F64));
  const iteration = openAsyncIteration(builder, items, emitAwait, IR_DYN_ASYNC_ITERATOR_OR_ARRAY_LIKE);
  const arrayLike = builder.collectBodyInstrs(() => {
    const length = ask(IR_DYN_LENGTH_OF_ARRAY_LIKE, [iteration.opened], F64);
    const below = (): IrValueId => builder.emitBinary("f64.lt", index(), length, irBool());
    collect([length], below, () => emitAwait(ask(IR_DYN_ARRAY_FROM_GET, [iteration.opened, index()], DYNAMIC)));
  });
  const iterated = builder.collectBodyInstrs(() =>
    runAsyncIteration(builder, iteration, ({ step, value }) => collect([], step, value)),
  );
  builder.emitIfStmt({ cond: iteration.isArrayLike(), then: arrayLike, else: iterated });
  return array();
}
