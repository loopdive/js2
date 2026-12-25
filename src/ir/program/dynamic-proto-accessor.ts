// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9372) The root's `__proto__` accessor (§20.1.3.8, Annex B.2.2.1 before ES2022) for a member access by that constant
 * key. The realm's Object.prototype holds the property, but not the code of its functions, so the access runs their
 * steps itself where the receiver's chain reaches the root's own property: the getter is [[GetPrototypeOf]], the setter
 * the [[SetPrototypeOf]] of `Object.setPrototypeOf` (`dynamic-set-prototype.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { objectRoot, realmCall } from "./dynamic-realm-calls.js";
import { setPrototypeOrThrow, withPrototype } from "./dynamic-set-prototype.js";
import { BOOLEAN, CARRIER, booleanConst, carried, type Arm } from "./dynamic-value-chains.js";
import { MEMBER_ACCESS_ARM, objectKinds } from "./dynamic-value-kinds.js";
import { prototypeWalk } from "./prototype-chain.js";

/** What a member access of `__proto__` runs of the root's accessor (`dynamic-member-access.ts`). */
export interface ProtoAccessor {
  /**
   * `accessor` where the access of `key` on the chain of the object `holder` finds the root's own property: no object
   * before the root owns the key. Else `other`, the access of the property the chain holds, or of a chain without the
   * root. A proxy on the chain answers by its own [[Get]] or [[Set]]: `other`. Where the program may have given the
   * root another property of the key (`ProgramObjects.redefinesRootProto`), finding the root's is the abort.
   */
  readonly reached: (instr: IrInstr, holder: IrValueId, key: IrValueId, accessor: Arm, other: Arm) => Arm;
  /** The setter with the object `target` for `this`. */
  readonly set: (instr: IrInstr, target: IrValueId, proto: IrValueId) => Arm;
}

/** The accessor's steps, written with the legalization's builders once they are made. */
export const protoAccessorOf = (statics: () => ObjectStaticBuilders): ProtoAccessor => ({
  reached: (...operands) => reachesRootAccessor(statics(), ...operands),
  set: (...operands) => protoSetter(statics(), ...operands),
});

function reachesRootAccessor(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  holder: IrValueId,
  key: IrValueId,
  accessor: Arm,
  other: Arm,
): Arm {
  const walked = objectKinds(b.admitted).filter((kind) => MEMBER_ACCESS_ARM[kind] !== "proxy");
  const owns = (object: IrValueId, r: IrValueId): IrInstr[] => b.selectorCall("js.object.has-own", [object, key], 0, r);
  // The walk goes on past an object of `walked` that does not own the key, and stops at the root, which does.
  const goesOn =
    (next: IrValueId): Arm =>
    (r) => {
      const [isWalked, owned] = [b.fresh(), b.fresh()];
      const unowned: Arm = (s) => [
        ...owns(next, owned),
        { kind: "unary", op: "i32.eqz", rand: owned, result: s, resultType: BOOLEAN },
      ];
      return [
        ...b.anyKind(instr, walked, next, isWalked),
        b.branch(isWalked, unowned, (s) => [booleanConst(false, s)], r, BOOLEAN),
      ];
    };
  // The realm's accessor functions are no values a property's can be compared with: where the program may have replaced
  // the root's property (by a data property or an accessor of its own), finding it is the abort.
  const rootsOwn: Arm = b.program.objects.redefinesRootProto
    ? (r) => b.abortAs(instr, "Object.prototype's `__proto__`, which the program may redefine", r, CARRIER)
    : accessor;
  return (r) => {
    const walk = prototypeWalk(b, instr, holder, walked, goesOn);
    const [owned, owner, root, reached] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
    return [
      ...owns(holder, owned),
      b.branch(
        owned,
        (s) => [carried(holder, s)],
        (s) => [...walk.instrs, carried(walk.end, s)],
        owner,
        CARRIER,
      ),
      ...objectRoot(b, root),
      realmCall("js.object.same-value", [owner, root], reached),
      b.branch(reached, rootsOwn, other, r, CARRIER),
    ];
  };
}

/**
 * §20.1.3.8.2 `set Object.prototype.__proto__` with the object `target` for `this`: a `proto` that is neither an object
 * nor null is ignored, a [[SetPrototypeOf]] that answers false is a TypeError. The answer is `target`, which the member
 * write that calls the setter does not read.
 */
const protoSetter = (b: ObjectStaticBuilders, instr: IrInstr, target: IrValueId, proto: IrValueId): Arm =>
  withPrototype(b, instr, proto, setPrototypeOrThrow(b, instr, target, proto), (r) => [carried(target, r)]);
