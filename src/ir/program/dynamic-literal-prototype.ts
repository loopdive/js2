// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8462) The dynamic-value legalization of `__proto__: value` in an object literal (§13.2.5.5
 * PropertyDefinitionEvaluation, `element-key.ts`'s `setLiteralPrototype`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { CARRIER } from "./dynamic-value-chains.js";
import { linkFresh } from "./prototype-chain-links.js";
import { IS_OBJECT, article, isOrdinaryObject } from "./dynamic-value-kinds.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/**
 * `__ir_literal_prototype(value, object)`: an object or null `value` becomes the [[Prototype]] of the literal's fresh
 * ordinary `object`; any other value is ignored. (#9722) A function or a proxy is a link of its own
 * (`prototype-chain-links.ts`); where the program does not expect one, that is the run-time abort.
 */
export function literalPrototypeAlgorithm(b: ObjectStaticBuilders, instr: Call): IrInstr[] {
  const [value, object] = instr.args as readonly [IrValueId, IrValueId];
  return b.answeringProxies.kindChain(
    instr,
    value,
    instr.result!,
    (kind, r) => {
      const done = b.intrinsic(instr, "js.value.undefined", [], r);
      if (kind === "null" || isOrdinaryObject(kind))
        return [realmCall("js.object.set-prototype-link", [object, value]), done];
      const exotic = linkFresh(b, kind, object, value);
      if (exotic) return [...exotic, done];
      return IS_OBJECT[kind] ? b.abort(instr, `an object literal whose prototype is ${article(kind)}`, r) : [done];
    },
    b.kinds.kindsOf(value),
    CARRIER,
  );
}
