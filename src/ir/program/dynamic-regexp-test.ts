// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import { IS_OBJECT } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";
import { REGEXP_EXEC_ID } from "./builtin-prototype-keys.js";

type Arm = (result: IrValueId) => IrInstr[];
const OBJECT_KINDS = ["object", "function"] as const;

/** RegExp.prototype.test applies ToString before RegExpExec and reports whether it returned an object. */
export function regexpTest(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const objects = b.admitted.filter((kind) => IS_OBJECT[kind]);
  const incompatible = (r: IrValueId): IrInstr[] =>
    regexpTypeError(b, call, "RegExp.prototype.test requires an object receiver", r);
  const object: Arm = (r) => {
    const [text, subject, name, key, exec, callable, different, override] = [
      b.fresh(),
      b.fresh(),
      b.fresh(),
      b.fresh(),
      b.fresh(),
      b.fresh(),
      b.fresh(),
      b.fresh(),
    ];
    const fallback = (s: IrValueId) => builtinFallback(b, call, subject, s);
    const native = identityTest(b, instr, REGEXP_EXEC_ID, exec, fallback);
    return [
      ...(call.args[0] === undefined ? [b.text("undefined", text)] : b.stringOf(instr, call.args[0], text)),
      carried(text, subject),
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

function regexpTypeError(
  b: ObjectStaticBuilders,
  { instr }: BuiltinCall,
  message: string,
  result: IrValueId,
): IrInstr[] {
  return typeErrorThen({ ...b, carrier: CARRIER }, message, b.intrinsic(instr, "js.value.undefined", [], result));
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

/** The non-callable-exec fallback checks for the internal matcher before entering RegExpBuiltinExec. */
function builtinFallback(b: ObjectStaticBuilders, call: BuiltinCall, subject: IrValueId, result: IrValueId): IrInstr[] {
  const { instr, receiver } = call;
  const incompatible: Arm = (r) => regexpTypeError(b, call, "RegExp exec requires a RegExp receiver", r);
  const matcher = (r: IrValueId): IrInstr[] => {
    const branded = b.fresh();
    return [
      realmCall("js.object.is-regexp", [receiver], branded),
      b.branch(branded, (s) => builtinMatch(b, call, subject, s), incompatible, r, CARRIER),
    ];
  };
  return b.kindChain(
    instr,
    receiver,
    result,
    (kind, r) => (kind === "object" ? matcher(r) : incompatible(r)),
    OBJECT_KINDS,
    CARRIER,
  );
}

/** The built-in exec's hit/miss result when the caller observes only its nullness. */
function builtinMatch(
  b: ObjectStaticBuilders,
  { instr, receiver }: BuiltinCall,
  subject: IrValueId,
  result: IrValueId,
) {
  const [name, key, index, start, matched] = [b.fresh(), b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  return [
    b.text("lastIndex", name),
    carried(name, key),
    realmCall("js.object.get", [receiver, key, receiver], index),
    ...b.toNumber(instr, index, start),
    realmCall("js.object.regexp-match", [receiver, subject, start], matched),
    b.intrinsic(instr, "js.boolean.box", [matched], result),
  ];
}
