// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9176) §20.5.3.4 Error.prototype.toString's text of an object, which its call, a conversion of an error, the
 * `stack` accessor (#8686) and Error.captureStackTrace (#8927) answer.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { getNamed, realmCall } from "./dynamic-realm-calls.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

/** Each part of the text with what an undefined one reads as, in the order they are read. */
const PARTS = [
  ["name", "Error"],
  ["message", ""],
] as const;

/**
 * ToString of `object`'s `name` and then of its `message`, joined by the realm. The usual part is a string, which
 * passes as the carrier it is.
 */
export function errorText(b: ObjectStaticBuilders, instr: IrInstr, object: IrValueId, result: IrValueId): IrInstr[] {
  const parts = PARTS.map(([key, absent]) => {
    const [value, text] = [b.fresh(), b.fresh()];
    const { instrs, get } = getNamed(b, object, key, value);
    const read = b.kindChain(
      instr,
      value,
      text,
      (kind, r) => {
        if (kind === "string") return [carried(value, r)];
        const string = b.fresh();
        const converted = kind === "undefined" ? [b.text(absent, string)] : b.stringOf(instr, value, string, [kind]);
        return [...converted, carried(string, r)];
      },
      b.kinds.kindsOf(value),
      CARRIER,
    );
    return { text, instrs: [...instrs, get, ...read] };
  });
  return [
    ...parts.flatMap(({ instrs }) => instrs),
    realmCall(
      "js.object.error-to-string",
      parts.map(({ text }) => text),
      result,
    ),
  ];
}
