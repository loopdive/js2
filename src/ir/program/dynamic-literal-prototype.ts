// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8462) The dynamic-value legalization of `__proto__: value` in an object literal (§13.2.5.5
 * PropertyDefinitionEvaluation, `element-key.ts`'s `setLiteralPrototype`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { CARRIER, carried } from "./dynamic-value-chains.js";
import { IS_OBJECT, article, isOrdinaryObject } from "./dynamic-value-kinds.js";
import { linkedObject, type linksByProxy } from "./prototype-chain-links.js";

type Call = Extract<IrInstr, { kind: "call" }>;

/**
 * `helper(value, object)`: an object or null `value` becomes the [[Prototype]] of the literal's fresh ordinary `object`;
 * any other value is ignored. The answer is the literal: `object`, or (#9741) where the prototype `links` by the proxy
 * carrier the object that has the properties of `object`. Any other prototype is the run-time abort.
 */
export const literalPrototype =
  (links: typeof linksByProxy) =>
  (b: ObjectStaticBuilders, instr: Call): IrInstr[] => {
    const [value, object] = instr.args as readonly [IrValueId, IrValueId];
    return b.answeringProxies.kindChain(
      instr,
      value,
      instr.result!,
      (kind, r) => {
        const same = carried(object, r);
        if (kind === "null" || isOrdinaryObject(kind))
          return [realmCall("js.object.set-prototype-link", [object, value]), same];
        if (links(kind, b.memberAccess.proxies)) {
          const none = b.fresh();
          return [
            { kind: "const", value: { kind: "null", ty: CARRIER }, result: none, resultType: CARRIER },
            realmCall("js.object.set-prototype-link", [object, none]),
            ...linkedObject(b, object, value)(r),
          ];
        }
        return IS_OBJECT[kind] ? b.abort(instr, `an object literal whose prototype is ${article(kind)}`, r) : [same];
      },
      b.kinds.kindsOf(value),
      CARRIER,
    );
  };
