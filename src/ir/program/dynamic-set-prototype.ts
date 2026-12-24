// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import { orThrow } from "./dynamic-define-property.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { tagSourceIds } from "./dynamic-object-tag.js";
import { objectRoot, realmCall, typeErrorAnswer, TO_OBJECT } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, booleanConst, carried, type Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT } from "./dynamic-value-kinds.js";

/** The TypeError of a new prototype that is neither an object nor null. */
export const NOT_A_PROTOTYPE = "Object prototype may only be an Object or null";

/** Validate the new prototype before dispatch, including on a proxy and for primitive Object targets. */
export function withPrototype(b: ObjectStaticBuilders, instr: IrInstr, proto: IrValueId, valid: Arm): Arm {
  return (r) =>
    b.answeringProxies.splitKinds(
      instr,
      proto,
      (k) => IS_OBJECT[k] || k === "null",
      valid,
      () => (s) => typeErrorAnswer(b, instr, NOT_A_PROTOTYPE, s),
      r,
      CARRIER,
    );
}

/**
 * `change` of the link of `target`, but the abort for a realm object a tag is read off by identity (`tagSourceIds`).
 * A program that can name `Symbol` reads each tag through the links.
 */
function unlessTagSource(b: ObjectStaticBuilders, instr: IrInstr, target: IrValueId, change: Arm): Arm {
  const ids = b.admitted.includes("symbol") ? [] : tagSourceIds(b.program);
  if (ids.length === 0) return change;
  const source = identityTest(b, instr, ids, target, (r) =>
    b.abortAs(instr, "a prototype change of a built-in object whose @@toStringTag is taken to be its own", r, BOOLEAN),
  );
  return (r) => [...source.instrs, b.branch(source.cond, source.answer, change, r, BOOLEAN)];
}

/** The abort of a change the realm cannot store. */
export const unsupportedChange =
  (b: ObjectStaticBuilders, instr: IrInstr): Arm =>
  (r) =>
    b.abortAs(instr, "a prototype change of or to an object that is no ordinary one", r, BOOLEAN);

/** §10.1.2.1. Only a proven ordinary link or null may reach the realm link writer.
 * The current link wins even on a non-extensible object. Every check precedes the single mutation. */
export function ordinarySetPrototype(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  proto: IrValueId,
): Arm {
  const answer =
    (value: boolean): Arm =>
    (r) => [booleanConst(value, r)];
  const denied = answer(false);
  const unsupported = unsupportedChange(b, instr);
  const guard =
    (
      condition:
        | "js.object.same-value"
        | "js.object.is-extensible"
        | "js.object.inherits"
        | "js.object.is-ordinary-carrier",
      args: IrValueId[],
      yes: Arm,
      no: Arm,
    ): Arm =>
    (r) => {
      const test = b.fresh();
      return [realmCall(condition, args, test), b.branch(test, yes, no, r, BOOLEAN)];
    };
  const write: Arm = (r) => [realmCall("js.object.set-prototype-link", [target, proto]), booleanConst(true, r)];
  const link: Arm = (r) =>
    b.splitKinds(
      instr,
      proto,
      (k) => k === "null",
      write,
      () =>
        guard(
          "js.object.is-ordinary-carrier",
          [proto],
          guard(
            "js.object.same-value",
            [target, proto],
            denied,
            guard("js.object.inherits", [proto, target], denied, write),
          ),
          unsupported,
        ),
      r,
      BOOLEAN,
    );
  const change: Arm = (r) => {
    const root = b.fresh();
    return [
      ...objectRoot(b, root),
      ...guard(
        "js.object.same-value",
        [target, root],
        denied,
        guard("js.object.is-extensible", [target], unlessTagSource(b, instr, target, link), denied),
      )(r),
    ];
  };
  const ordinary: Arm = (r) => {
    const current = b.fresh();
    return [
      realmCall("js.object.get-prototype-of", [target], current),
      ...guard("js.object.same-value", [current, proto], answer(true), change)(r),
    ];
  };
  return guard("js.object.is-ordinary-carrier", [target], ordinary, unsupported);
}

/** §20.1.2.22. RequireObjectCoercible precedes the prototype check. */
export function objectSetPrototype(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  target: IrValueId,
  proto: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const answer: Arm = (r) => [carried(target, r)];
  const set = orThrow(b, instr, "Cannot change prototype", target, ordinarySetPrototype(b, instr, target, proto));
  const valid: Arm = (r) =>
    b.splitKinds(
      instr,
      target,
      (k) => IS_OBJECT[k],
      set,
      () => answer,
      r,
      CARRIER,
    );
  return b.splitKinds(
    instr,
    target,
    (k) => k === "null" || k === "undefined",
    (r) => typeErrorAnswer(b, instr, TO_OBJECT, r),
    () => withPrototype(b, instr, proto, valid),
    result,
    CARRIER,
  );
}
