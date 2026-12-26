// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9122) The bodies of the functions of `SHARED_ITERATION` (`dynamic-shared-iteration.ts`), by helper symbol. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { undefinedAnswer } from "./builtin-method-algorithms.js";
import { getIterator, type Iterated } from "./dynamic-for-of.js";
import { pairOf } from "./dynamic-iterator-pair.js";
import { closeInPlace, defaultCloseInPlace, stepInPlace, type CloseCompletion } from "./dynamic-iterator-protocol.js";
import { FAMILY_CODES } from "./dynamic-iterator-record.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { SHARED_ITERATION, WHAT } from "./dynamic-shared-iteration.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";

type SharedBody = (b: ObjectStaticBuilders, call: Extract<IrInstr, { kind: "call" }>) => IrInstr[];

const open: SharedBody = (b, call) => {
  const opened: Iterated = (family, record) => (r) => {
    if (record) return pairOf(b, record())(r);
    const code = b.fresh();
    return [numberConst(FAMILY_CODES[family], code), b.intrinsic(call, "js.number.box", [code], r)];
  };
  return getIterator(b, call, call.args[0]!, WHAT, opened, call.result!);
};

const step: SharedBody = (b, call) => {
  const [iterator, next] = call.args as [IrValueId, IrValueId];
  const [answer, proceed] = [b.fresh(), b.fresh()];
  return [
    ...stepInPlace(b, call, WHAT, { iterator, next }, answer, proceed),
    b.branch(proceed, (r) => [carried(answer, r)], undefinedAnswer(b, call), call.result!, CARRIER),
  ];
};

const close =
  (completion: CloseCompletion): SharedBody =>
  (b, call) => [...closeInPlace(b, call, WHAT, call.args[0]!, completion), ...undefinedAnswer(b, call)(call.result!)];

const closeDefault: SharedBody = (b, call) => [
  ...(defaultCloseInPlace(b, call, WHAT) ?? []),
  ...undefinedAnswer(b, call)(call.result!),
];

export const ITERATION_ALGORITHMS = [
  [SHARED_ITERATION.helperOf("open"), open],
  [SHARED_ITERATION.helperOf("step"), step],
  [SHARED_ITERATION.helperOf("close"), close("normal")],
  [SHARED_ITERATION.helperOf("close_throw"), close("throw")],
  [SHARED_ITERATION.helperOf("close_default"), closeDefault],
] as const;
