// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The two errors [[Construct]] of a derived class throws once its constructor returned (§10.2.2 steps 12–14). The
 * constructor's execution context is gone by then, so they are the errors of the realm that runs the `new`. (#9218) A
 * program that makes realms cannot throw them in the class's trampoline, which runs in the class's realm: there the
 * construction answers its frame's record (`classes/derived-constructors.ts`), which no program value reaches, marked
 * with the error that is due, and the code around the call ({@link completedConstruction}) throws it. The mark is a
 * read-only property that holds the record itself, under a name no program has a reason to spell.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { NON_ENUMERABLE_DATA_DESCRIPTOR, DESCRIPTOR_WORD } from "../../shared/contracts/descriptor-word.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { namedKey, realmCall, referenceErrorAnswer, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { crossesRealms, isOrdinaryObject } from "./dynamic-value-kinds.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";

type Failure = "invalid-result" | "unbound-this";

/** Each failure's error, and the read-only property of the record that names it. */
const FAILURES = {
  "invalid-result": {
    slot: "construction.invalid-result",
    error: typeErrorAnswer,
    message: "Derived constructors may only return object or undefined",
  },
  "unbound-this": {
    slot: "construction.unbound-this",
    error: referenceErrorAnswer,
    message:
      "Must call super constructor in derived class before accessing 'this' or returning from derived constructor",
  },
} as const;

const READ_ONLY = NON_ENUMERABLE_DATA_DESCRIPTOR & ~DESCRIPTOR_WORD.writable;

const thrown =
  (b: ObjectStaticBuilders, instr: IrInstr, failure: Failure): Arm =>
  (r) =>
    FAILURES[failure].error(b, instr, FAILURES[failure].message, r);

/** The end of a derived construction that fails, whose frame holds `record`. */
export function failedConstruction(b: ObjectStaticBuilders, instr: IrInstr, failure: Failure, record: IrValueId): Arm {
  if (!crossesRealms(b.program)) return thrown(b, instr, failure);
  return (r) => {
    const { key, instrs } = namedKey(b, FAILURES[failure].slot);
    const word = b.fresh();
    return [
      ...instrs,
      numberConst(READ_ONLY, word),
      realmCall("js.object.define-data", [record, key, record, word]),
      carried(record, r),
    ];
  };
}

/** `construct`, a [[Construct]] the code at `instr` runs, with the error of a failed one thrown here. */
export function completedConstruction(b: ObjectStaticBuilders, instr: IrInstr, construct: Arm): Arm {
  if (!crossesRealms(b.program)) return construct;
  return (result) => {
    const made = b.fresh();
    const unlessFailed =
      (failure: Failure, otherwise: Arm): Arm =>
      (r) => {
        const { key, instrs } = namedKey(b, FAILURES[failure].slot);
        const failed = b.fresh();
        return [
          ...instrs,
          realmCall("js.object.owns-read-only", [made, key], failed),
          b.branch(failed, thrown(b, instr, failure), otherwise, r, CARRIER),
        ];
      };
    const answer: Arm = (r) => [carried(made, r)];
    const checked = unlessFailed("invalid-result", unlessFailed("unbound-this", answer));
    return [
      ...construct(made),
      ...b.answeringProxies.splitKinds(instr, made, isOrdinaryObject, checked, () => answer, result, CARRIER),
    ];
  };
}
