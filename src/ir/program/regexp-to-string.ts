// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8424) RegExp.prototype.toString (§22.2.6.17), also the ToString and ToPrimitive of a RegExp. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Call } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { type CarrierKind, IS_OBJECT } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import { sharedCall } from "./shared-function-family.js";
import { REGEXP_TO_STRING_HELPER } from "./to-primitive-variants.js";

const METHOD = "RegExp.prototype.toString";

/** RegExp.prototype.toString of `receiver` (of `kinds`), whose steps a program with shared conversions calls. */
export function regexpToString(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  receiver: IrValueId,
  kinds: readonly CarrierKind[],
): Arm {
  const object: Arm = (r) =>
    b.program.sharedToPrimitive
      ? [sharedCall(instr, REGEXP_TO_STRING_HELPER, [receiver], r, CARRIER)]
      : sourceAndFlags(b, instr, receiver, r);
  return (r) =>
    b.kindChain(
      instr,
      receiver,
      r,
      (kind, s) => {
        if (kind === "proxy") return b.abort(instr, `${METHOD} on a Proxy`, s);
        return IS_OBJECT[kind] ? object(s) : typeErrorAnswer(b, instr, `${METHOD} requires an object receiver`, s);
      },
      kinds,
      CARRIER,
    );
}

/** `REGEXP_TO_STRING_HELPER(object)`, the shared function's body. */
export const sharedRegExpToString = (b: ObjectStaticBuilders, instr: Call): IrInstr[] =>
  sourceAndFlags(b, instr, instr.args[0]!, instr.result!);

/** "/" source "/" flags of `object`, both read as properties and converted, into `result`. */
function sourceAndFlags(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, result: IrValueId): IrInstr[] {
  const read = (name: string, text: IrValueId): IrInstr[] => {
    const value = b.fresh();
    const property = getNamed(b, object, name, value);
    return [...property.instrs, property.get, ...b.stringOf(instr, value, text)];
  };
  const [slash, source, open, closed, flags, whole] = Array.from({ length: 6 }, b.fresh);
  return [
    b.text("/", slash),
    ...read("source", source),
    b.concat(slash, source, open),
    b.concat(open, slash, closed),
    ...read("flags", flags),
    b.concat(closed, flags, whole),
    carried(whole, result),
  ];
}
