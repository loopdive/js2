// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's RegExp.prototype methods, `test` and (#7715) `exec`, despite the module's name (#7722's; the rename
 * follows once both have landed): `test` is RegExpExec, which honours a program's own `exec`; `exec` is
 * RegExpBuiltinExec. Both convert the subject ({@link subjectString}); `exec`, and `test` where `exec` is the built-in,
 * brand the receiver ({@link requireRegExp}) and match from its `lastIndex` in the realm ({@link builtinExec}). The
 * realm contract differs: a Boolean for `test`, the match Array or `null` for `exec`.
 */
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import { IS_OBJECT } from "./dynamic-value-kinds.js";
import { booleanConst } from "./dynamic-value-chains.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";
import { REGEXP_EXEC_ID } from "./builtin-prototype-keys.js";
import type { REGEXP_MATCH_CONTRACTS } from "../../runtime/contracts/native-realm-catalog.js";

export type Arm = (result: IrValueId) => IrInstr[];
const OBJECT_KINDS = ["object", "function"] as const;

/** RegExp.prototype.test applies ToString before RegExpExec and reports whether it returned an object. */
export function regexpTest(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const objects = b.admitted.filter((kind) => IS_OBJECT[kind]);
  const incompatible = (r: IrValueId): IrInstr[] =>
    regexpTypeError(b, call, "RegExp.prototype.test requires an object receiver", r);
  const object: Arm = (r) => {
    const [subject, name, key, exec, callable, different, override] = [
      b.fresh(),
      b.fresh(),
      b.fresh(),
      b.fresh(),
      b.fresh(),
      b.fresh(),
      b.fresh(),
    ];
    const fallback: Arm = (s) => requireRegExp(b, call, (t) => builtinTest(b, call, subject, t), s);
    const native = identityTest(b, instr, REGEXP_EXEC_ID, exec, fallback);
    return [
      ...subjectString(b, call, subject),
      b.text("exec", name),
      carried(name, key),
      realmCall("js.object.get", [receiver, key, receiver], exec),
      ...native.instrs,
      ...b.anyKind(instr, ["function"], exec, callable),
      { kind: "unary", op: "i32.eqz", rand: native.cond, result: different, resultType: BOOLEAN },
      { kind: "binary", op: "i32.and", lhs: callable, rhs: different, result: override, resultType: BOOLEAN },
      b.branch(override, (s) => testExecResult(b, call, exec, subject, s), native.answer, r, CARRIER),
    ];
  };
  const isObject = b.fresh();
  return [...b.anyKind(instr, objects, receiver, isObject), b.branch(isObject, object, incompatible, result, CARRIER)];
}

/** RegExp.prototype.exec is RegExpBuiltinExec on a branded receiver: the brand, then ToString, then the match. */
export function regexpExec(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const subject = b.fresh();
  return requireRegExp(
    b,
    call,
    (r) => [...subjectString(b, call, subject), ...builtinExec(b, call, subject, "js.object.regexp-exec", r)],
    result,
  );
}

function regexpTypeError(
  b: ObjectStaticBuilders,
  { instr }: BuiltinCall,
  message: string,
  result: IrValueId,
): IrInstr[] {
  return typeErrorThen({ ...b, carrier: CARRIER }, message, b.intrinsic(instr, "js.value.undefined", [], result));
}

/** ToString of the call's first argument (`undefined` where it has none) into the carrier `subject`. */
function subjectString(b: ObjectStaticBuilders, { instr, args }: BuiltinCall, subject: IrValueId): IrInstr[] {
  const text = b.fresh();
  return [
    ...(args[0] === undefined ? [b.text("undefined", text)] : b.stringOf(instr, args[0], text)),
    carried(text, subject),
  ];
}

/** RegExpExec accepts a callable's object or null result and throws for all other values. */
function testExecResult(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  exec: IrValueId,
  subject: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver } = call;
  if (!b.program.objects.functions) return b.abort(instr, "RegExpExec through an unsupported builtin", result);
  const [value, valid] = [b.fresh(), b.fresh()];
  return [
    {
      kind: "call",
      target: irClosureMethodReference(1),
      args: [receiver, exec, subject],
      result: value,
      resultType: CARRIER,
    },
    ...b.anyKind(instr, ["null", ...OBJECT_KINDS], value, valid),
    b.branch(
      valid,
      (r) => {
        const [isNull, matched] = [b.fresh(), b.fresh()];
        return [
          ...b.anyKind(instr, ["null"], value, isNull),
          { kind: "unary", op: "i32.eqz", rand: isNull, result: matched, resultType: BOOLEAN },
          b.intrinsic(instr, "js.boolean.box", [matched], r),
        ];
      },
      (r) => regexpTypeError(b, call, "RegExp exec method must return an object or null", r),
      result,
      CARRIER,
    ),
  ];
}

/** (#7699) Whether `value` has [[RegExpMatcher]], into `result`: an object the realm made a RegExp. */
export function isRealmRegExp(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const isObject = b.fresh();
  return [
    ...b.anyKind(instr, ["object"], value, isObject),
    b.branch(
      isObject,
      (r) => [realmCall("js.object.is-regexp", [value], r)],
      (r) => [booleanConst(false, r)],
      result,
      BOOLEAN,
    ),
  ];
}

/** RequireInternalSlot(R, [[RegExpMatcher]]): `branded` where the receiver is a realm RegExp, else the TypeError. */
function requireRegExp(b: ObjectStaticBuilders, call: BuiltinCall, branded: Arm, result: IrValueId): IrInstr[] {
  const incompatible: Arm = (r) => regexpTypeError(b, call, "RegExp exec requires a RegExp receiver", r);
  const isRegExp = b.fresh();
  return [
    ...isRealmRegExp(b, call.instr, call.receiver, isRegExp),
    b.branch(isRegExp, branded, incompatible, result, CARRIER),
  ];
}

/** The built-in exec's hit/miss result when the caller observes only its nullness. */
function builtinTest(b: ObjectStaticBuilders, call: BuiltinCall, subject: IrValueId, result: IrValueId): IrInstr[] {
  const matched = b.fresh();
  return [
    ...builtinExec(b, call, subject, "js.object.regexp-match", matched),
    b.intrinsic(call.instr, "js.boolean.box", [matched], result),
  ];
}

/**
 * RegExpBuiltinExec past the brand and ToString: [[Get]] and ToNumber of the receiver's `lastIndex` (the realm
 * completes ToLength), then the realm's match `contract` of `subject` from it.
 */
function builtinExec(
  b: ObjectStaticBuilders,
  { instr, receiver }: BuiltinCall,
  subject: IrValueId,
  contract: (typeof REGEXP_MATCH_CONTRACTS)[number],
  result: IrValueId,
): IrInstr[] {
  const [name, key, index, start] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  return [
    b.text("lastIndex", name),
    carried(name, key),
    realmCall("js.object.get", [receiver, key, receiver], index),
    ...b.toNumber(instr, index, start),
    realmCall(contract, [receiver, subject, start], result),
  ];
}
