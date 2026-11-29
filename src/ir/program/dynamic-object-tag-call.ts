// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7574, #7557) The folded `Object.prototype.toString.call(v)` (`dyn.object_tag`), answered by identity: the method
 * the root holds as `toString` (`conversionMethodTests`), called through the `call` that method holds.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { OBJECT_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import { FUNCTION_CALL_ID, FUNCTION_PROTOTYPE_ID } from "./builtin-function-ids.js";
import {
  builtinMethodChain,
  conversionMethodTests,
  identityTest,
  tagAnswer,
  type BuiltinMethodBuilders,
  type BuiltinMethodTest,
} from "./dynamic-builtin-methods.js";
import { objectTagOf } from "./dynamic-object-tag.js";
import { realmCall } from "./dynamic-realm-calls.js";
import type { ChainBuilders } from "./dynamic-value-chains.js";
import { holdsFamily, type LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";

type Arm = (result: IrValueId) => IrInstr[];

/** (#7557) Whether `callee` is the realm's `Function.prototype.call` (§20.2.3.3), answering `answer`. */
export const realmCallTest = (b: ChainBuilders, instr: IrInstr, callee: IrValueId, answer: Arm): BuiltinMethodTest =>
  identityTest(b, instr, FUNCTION_CALL_ID, callee, answer);

/**
 * (#7557) `answer` where the `call` that `holder` holds is the realm's (§20.2.3.3, read through [[Get]]: an own `call`
 * of a method counts as much as a replaced `Function.prototype.call`); any other is the run-time abort.
 */
function throughRealmCall(b: ChainBuilders, instr: IrInstr, holder: IrValueId, answer: Arm): Arm {
  const [text, key, callee] = [b.fresh(), b.fresh(), b.fresh()];
  const realms = () => realmCallTest(b, instr, callee, answer);
  return (r) => [
    b.text("call", text),
    carried(text, key),
    realmCall("js.object.get", [holder, key, holder], callee),
    ...builtinMethodChain(
      b,
      [realms],
      (s) => b.abort(instr, "a `call` that is not Function.prototype.call", s),
      CARRIER,
    )(r),
  ];
}

/**
 * `Object.prototype.toString.call(v)` (`dyn.object_tag`) into its result, by identity. (#7574) Where the program can
 * obtain the root, the method is the one the root holds as `toString`, answered by `conversionMethods`, called
 * through the `call` that method holds ({@link throughRealmCall}); any other method is the run-time abort. Elsewhere
 * no program value is the method: it is the realm's, and its `call` is the one Function.prototype holds, which only a
 * program that holds the Function family can obtain and replace. A program that holds neither family observes the tag
 * alone.
 */
export function dynamicObjectTag(
  b: BuiltinMethodBuilders,
  program: LegalizationProgram,
  instr: Extract<IrInstr, { kind: "dyn.object_tag" }>,
): IrInstr[] {
  const root = holdsFamily(program, "object");
  if (!root && !holdsFamily(program, "function")) return objectTagOf(b, program, instr, instr.value, instr.result!);
  const [holder, text, key, method, tag] = [b.fresh(), b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  // Every method of the table answers a string.
  b.kinds.learn(tag, ["string"]);
  const tagged = (read: IrInstr[], call: Arm): IrInstr[] => [
    ...read,
    ...call(tag),
    ...b.stringOf(instr, tag, instr.result!),
  ];
  if (!root)
    return tagged(
      b.realmIntrinsic(FUNCTION_PROTOTYPE_ID, holder),
      throughRealmCall(b, instr, holder, tagAnswer(b, program, instr, instr.value)),
    );
  const call = { instr, method, receiver: instr.value };
  const tests = conversionMethodTests(b, program, "toString", call).map((test) => () => {
    const held = test();
    return { ...held, answer: throughRealmCall(b, instr, method, held.answer) };
  });
  return tagged(
    [
      ...b.realmIntrinsic(OBJECT_PROTOTYPE_ID, holder),
      b.text("toString", text),
      carried(text, key),
      realmCall("js.object.get", [holder, key, holder], method),
    ],
    builtinMethodChain(
      b,
      tests,
      (r) => b.abort(instr, "Object.prototype.toString replaced by a method the realm cannot call", r),
      CARRIER,
    ),
  );
}
