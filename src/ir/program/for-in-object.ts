// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9343) The object that a for-in over a value of unknown kind walks. */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { OBJECT_OF_PRIMITIVE } from "./builtin-prototype-keys.js";
import { createDataProperty } from "./dynamic-array-like.js";
import { indexLoop } from "./dynamic-index-loop.js";
import { heldObjectOf } from "./dynamic-object-constructors.js";
import { type ObjectStaticBuilders, toPropertyKey } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import { stringLength } from "./string-positions.js";

/** An ordinary object with the index keys of the string `value`, which has no other enumerable key of its own. */
function indexKeysOf(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, object: IrValueId): IrInstr[] {
  const [text, length, start] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    realmCall("js.object.create-default", [], object),
    b.intrinsic(instr, "js.value.as_string", [value], text),
    stringLength(text, length),
    numberConst(0, start),
    ...indexLoop(b, "walked string", start, length, (index) => {
      const [boxed, key] = [b.fresh(), b.fresh()];
      b.kinds.learn(boxed, ["number"]);
      return [
        b.intrinsic(instr, "js.number.box", [index], boxed),
        ...toPropertyKey(b, instr, boxed, key),
        ...createDataProperty(b, object, key, boxed),
      ];
    }),
  ];
}

/**
 * (#9343) The object a for-in walks: a string's String object, (#9741) that of any other primitive. The realm's key list
 * answers any other value. (#10079) Where the program holds no such object, it cannot reach the prototype either,
 * so an ordinary object with the same keys does.
 */
export function dynamicForInObject(b: ObjectStaticBuilders, instr: Extract<IrInstr, { kind: "call" }>): IrInstr[] {
  const receiver = instr.args[0]!;
  const walked = (kind: CarrierKind, r: IrValueId): IrInstr[] => {
    if (!(kind in OBJECT_OF_PRIMITIVE)) return [carried(receiver, r)];
    const held = heldObjectOf(b, b.program.objects, receiver, kind, r);
    if (held) return held;
    return kind === "string" ? indexKeysOf(b, instr, receiver, r) : [realmCall("js.object.create-default", [], r)];
  };
  return b.answeringProxies.kindChain(instr, receiver, instr.result!, walked, b.kinds.kindsOf(receiver), CARRIER);
}
