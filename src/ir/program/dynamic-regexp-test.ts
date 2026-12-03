// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's RegExp methods, `test`, (#7715) `exec` and (#7700) String.prototype.replace's @@replace, despite the
 * module's name (#7722's; the rename follows once they have landed): `test` is RegExpExec, which honours a program's
 * own `exec`; `exec` is RegExpBuiltinExec. All convert their strings ({@link stringArgument}), brand the RegExp
 * ({@link requireRegExp}) and match from its `lastIndex` in the realm ({@link builtinExec}); `test` and `replace` call
 * the built-in only where the RegExp's `exec` is the realm's own ({@link execDispatch}). The realm contract differs: a
 * Boolean for `test`, the match Array or `null` for `exec`, the replaced string for `replace`.
 */
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import { IS_OBJECT, holdsFamily } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, carried } from "./dynamic-value-types.js";
import { REGEXP_EXEC_ID } from "./builtin-prototype-keys.js";
import type { REGEXP_MATCH_CONTRACTS } from "../../runtime/contracts/native-realm-catalog.js";

type Arm = (result: IrValueId) => IrInstr[];
const OBJECT_KINDS = ["object", "function"] as const;

/** RegExp.prototype.test applies ToString before RegExpExec and reports whether it returned an object. */
export function regexpTest(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, receiver, args } = call;
  const objects = b.admitted.filter((kind) => IS_OBJECT[kind]);
  const incompatible = (r: IrValueId): IrInstr[] =>
    regexpTypeError(b, call, "RegExp.prototype.test requires an object receiver", r);
  const object: Arm = (r) => {
    const subject = b.fresh();
    return [
      ...stringArgument(b, instr, args[0], subject),
      ...execDispatch(
        b,
        instr,
        receiver,
        (exec, s) => testExecResult(b, call, exec, subject, s),
        (s) => requireReceiverRegExp(b, call, (t) => builtinTest(b, call, subject, t), s),
        r,
      ),
    ];
  };
  const isObject = b.fresh();
  return [...b.anyKind(instr, objects, receiver, isObject), b.branch(isObject, object, incompatible, result, CARRIER)];
}

/** RegExp.prototype.exec is RegExpBuiltinExec on a branded receiver: the brand, then ToString, then the match. */
export function regexpExec(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const subject = b.fresh();
  return requireReceiverRegExp(
    b,
    call,
    (r) => [
      ...stringArgument(b, call.instr, call.args[0], subject),
      ...builtinExec(b, call, subject, "js.object.regexp-exec", r),
    ],
    result,
  );
}

/**
 * (#7700) String.prototype.replace past RequireObjectCoercible: where `searchValue` is a realm RegExp, its @@replace
 * (§22.2.6.11) for the realm's own `exec` and a string replacement. ToString(this), IsCallable then ToString of
 * `replaceValue`, the `exec` read, then the realm's search loop. Any other search value (a string search, a program's
 * Symbol.replace), a function replacement, a program's own `exec`, and a program whose literals may name a group
 * (whose `$<name>` needs namedCaptures) are the run-time abort.
 */
export function regexpReplace(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [search, replacement],
  } = call;
  const unsupported =
    (detail: string): Arm =>
    (r) =>
      b.abort(instr, `String.prototype.replace ${detail}`, r);
  const notRegExp = unsupported("with a search value that is not a RegExp");
  if (search === undefined || !holdsFamily(b.program, "regexp")) return notRegExp(result);
  if (b.program.objects.regexpUnbuiltMatchParts)
    return unsupported("in a program whose RegExp literals may name a group")(result);
  const [subject, template] = [b.fresh(), b.fresh()];
  const overridden = unsupported("through a RegExp whose exec the program replaced");
  const replaced: Arm = (r) => [
    ...stringArgument(b, instr, replacement, template),
    ...execDispatch(
      b,
      instr,
      search,
      (_, s) => overridden(s),
      (s) => builtinExec(b, { ...call, receiver: search }, subject, "js.object.regexp-replace", s, template),
      r,
    ),
  ];
  const strings: Arm = (r) => {
    const conversion = stringArgument(b, instr, receiver, subject);
    if (replacement === undefined) return [...conversion, ...replaced(r)];
    const callable = b.fresh();
    return [
      ...conversion,
      ...b.anyKind(instr, ["function"], replacement, callable),
      b.branch(callable, unsupported("with a function replacement"), replaced, r, CARRIER),
    ];
  };
  return requireRegExp(b, instr, search, strings, notRegExp, result);
}

function regexpTypeError(
  b: ObjectStaticBuilders,
  { instr }: BuiltinCall,
  message: string,
  result: IrValueId,
): IrInstr[] {
  return typeErrorThen({ ...b, carrier: CARRIER }, message, b.intrinsic(instr, "js.value.undefined", [], result));
}

/** ToString of `value` (`undefined` where the call passes none) into the carrier `result`. */
function stringArgument(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const text = b.fresh();
  return [
    ...(value === undefined ? [b.text("undefined", text)] : b.stringOf(instr, value, text)),
    carried(text, result),
  ];
}

/**
 * RegExpExec's choice: Get(R, "exec"), then `overridden` of it where it is a callable other than the realm's own
 * `exec`, else `builtin` (RegExpBuiltinExec).
 */
function execDispatch(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  overridden: (exec: IrValueId, result: IrValueId) => IrInstr[],
  builtin: Arm,
  result: IrValueId,
): IrInstr[] {
  const [name, key, exec, callable, different, override] = [
    b.fresh(),
    b.fresh(),
    b.fresh(),
    b.fresh(),
    b.fresh(),
    b.fresh(),
  ];
  const native = identityTest(b, instr, REGEXP_EXEC_ID, exec, builtin);
  return [
    b.text("exec", name),
    carried(name, key),
    realmCall("js.object.get", [regexp, key, regexp], exec),
    ...native.instrs,
    ...b.anyKind(instr, ["function"], exec, callable),
    { kind: "unary", op: "i32.eqz", rand: native.cond, result: different, resultType: BOOLEAN },
    { kind: "binary", op: "i32.and", lhs: callable, rhs: different, result: override, resultType: BOOLEAN },
    b.branch(override, (r) => overridden(exec, r), native.answer, result, CARRIER),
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

/** RequireInternalSlot(R, [[RegExpMatcher]]): `branded` where `regexp` is a realm RegExp, else `otherwise`. */
function requireRegExp(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  branded: Arm,
  otherwise: Arm,
  result: IrValueId,
): IrInstr[] {
  const [isObject, isRegExp] = [b.fresh(), b.fresh()];
  const object: Arm = (r) => [
    realmCall("js.object.is-regexp", [regexp], isRegExp),
    b.branch(isRegExp, branded, otherwise, r, CARRIER),
  ];
  return [...b.anyKind(instr, ["object"], regexp, isObject), b.branch(isObject, object, otherwise, result, CARRIER)];
}

/** {@link requireRegExp} of a RegExp method's receiver, whose failure is the TypeError. */
function requireReceiverRegExp(b: ObjectStaticBuilders, call: BuiltinCall, branded: Arm, result: IrValueId) {
  const incompatible: Arm = (r) => regexpTypeError(b, call, "RegExp exec requires a RegExp receiver", r);
  return requireRegExp(b, call.instr, call.receiver, branded, incompatible, result);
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
 * completes ToLength), then the realm's match `contract` of `subject` from it, and of `replace`'s `template`.
 */
function builtinExec(
  b: ObjectStaticBuilders,
  { instr, receiver }: BuiltinCall,
  subject: IrValueId,
  contract: (typeof REGEXP_MATCH_CONTRACTS)[number],
  result: IrValueId,
  template?: IrValueId,
): IrInstr[] {
  const [name, key, index, start] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  return [
    b.text("lastIndex", name),
    carried(name, key),
    realmCall("js.object.get", [receiver, key, receiver], index),
    ...b.toNumber(instr, index, start),
    realmCall(contract, [receiver, subject, start, ...(template === undefined ? [] : [template])], result),
  ];
}
