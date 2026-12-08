// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's RegExp methods: `test`, (#7715) `exec`, (#7700) String.prototype.replace's @@replace and (#7920)
 * String.prototype.match's @@match. The module keeps #7722's name because it is an entry of an active
 * compiler-boundaries layer, which a rename would demote (`check-compiler-boundaries.mjs`); renaming it needs a
 * moves-aware gate. `test` is RegExpExec, which honours a program's own `exec`; `exec` is RegExpBuiltinExec. All
 * convert their strings ({@link stringArgument}), brand the RegExp ({@link requireRegExp}) and match from its
 * `lastIndex` in the realm ({@link builtinExec}); `test` calls the built-in only where the RegExp's `exec` is the
 * realm's own ({@link execDispatch}), and (#7826) `match`, `replace` and split only where the RegExp's protocol is
 * %RegExp.prototype%'s ({@link ownProtocol}). The realm contract differs: a Boolean for `test`, the match Array or
 * `null` for `exec` and `match`, the replaced string for `replace`.
 */
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorThen } from "./dynamic-realm-calls.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import { IS_OBJECT, holdsFamily, holdsRegExpExec } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, carried } from "./dynamic-value-types.js";
import { type Arm, I32, booleanConst } from "./dynamic-value-chains.js";
import { REGEXP_EXEC_ID } from "./builtin-prototype-keys.js";
import type { REGEXP_MATCH_CONTRACTS } from "../../runtime/contracts/native-realm-catalog.js";
import { REGEXP_GLOBAL_ANSWER } from "../../shared/contracts/regexp-global-answer.js";

type MatchContract = (typeof REGEXP_MATCH_CONTRACTS)[number];
/** The operands a match contract takes after `lastIndex`: `replace`'s template. */
type TrailingOperands<C extends MatchContract> = C extends "js.object.regexp-replace"
  ? readonly [template: IrValueId]
  : readonly [];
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
      ...builtinExec(b, call.instr, call.receiver, subject, "js.object.regexp-exec", [], r),
    ],
    result,
  );
}

/**
 * (#7700) String.prototype.replace past RequireObjectCoercible: where `searchValue` is a realm RegExp, its @@replace
 * (§22.2.6.11) for the realm's own `exec` and a string replacement. ToString(this), IsCallable then ToString of
 * `replaceValue`, the flags read ({@link ownProtocol}), then the realm's search loop: from 0 for a global RegExp, whose
 * `lastIndex` the spec neither reads nor converts, else from ToNumber(lastIndex). Any other search value (a string
 * search, a program's Symbol.replace), a function replacement, a RegExp with an own property besides `lastIndex`, and a
 * program whose literals may name a group (whose `$<name>` needs namedCaptures) are the run-time abort.
 */
export function regexpReplace(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [search, replacement],
  } = call;
  const unsupported = methodAbort(b, instr, "String.prototype.replace");
  const notRegExp = unsupported("with a search value that is not a RegExp");
  if (search === undefined || !holdsFamily(b.program, "regexp")) return notRegExp(result);
  if (b.program.objects.regexpUnbuiltMatchParts.has("groups"))
    return unsupported("in a program whose RegExp literals may name a group")(result);
  const [subject, template] = [b.fresh(), b.fresh()];
  const contract = "js.object.regexp-replace";
  const fromZero: Arm = (r) => {
    const start = b.fresh();
    return [
      { kind: "const", value: { kind: "f64", value: 0 }, result: start, resultType: F64 },
      realmCall(contract, [search, subject, start, template], r),
    ];
  };
  const fromLastIndex: Arm = (r) => builtinExec(b, instr, search, subject, contract, [template], r);
  const replaced: Arm = (r) => [
    ...stringArgument(b, instr, replacement, template),
    ...ownProtocol(b, search, unsupported, byGlobal(b, fromZero, fromLastIndex), r),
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

/**
 * String.prototype.match past RequireObjectCoercible: where `regexp` is a realm RegExp, its @@match (§22.2.6.8) for the
 * realm's own protocol ({@link ownProtocol}). ToString(this), the flags read, then for a non-global RegExp
 * RegExpBuiltinExec from ToNumber(lastIndex): the match Array or `null`. A global RegExp (whose answer is the Array of
 * every match), any other argument (a string pattern, `undefined`, a program's Symbol.match), a RegExp with an own
 * property besides `lastIndex` and a program whose literals may need the match's groups or indices (which `exec`'s
 * realm Array does not build) are the run-time abort.
 */
export function regexpMatch(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [regexp],
  } = call;
  const unsupported = methodAbort(b, instr, "String.prototype.match");
  const notRegExp = unsupported("with an argument that is not a RegExp");
  if (regexp === undefined || !holdsFamily(b.program, "regexp")) return notRegExp(result);
  if (!holdsRegExpExec(b.program.objects))
    return unsupported("in a program whose RegExp literals may need groups or indices")(result);
  const subject = b.fresh();
  const exec: Arm = (r) => builtinExec(b, instr, regexp, subject, "js.object.regexp-exec", [], r);
  const matched: Arm = (r) => [
    ...stringArgument(b, instr, receiver, subject),
    ...ownProtocol(b, regexp, unsupported, byGlobal(b, unsupported("with a global RegExp"), exec), r),
  ];
  return requireRegExp(b, instr, regexp, matched, notRegExp, result);
}

/** An abort of the calling method, `detail` naming the unsupported case. */
export type Unsupported = (detail: string) => Arm;

/** The run-time aborts of the built-in `method` called at `instr`. */
export const methodAbort =
  (b: ObjectStaticBuilders, instr: IrInstr, method: string): Unsupported =>
  (detail) =>
  (r) =>
    b.abort(instr, `${method} ${detail}`, r);

/**
 * (#7826) The RegExp protocol of a realm RegExp `regexp` is %RegExp.prototype%'s, whose properties no program changes
 * (the kernel aborts the write: `NativeRealmIntrinsic.fixed`), where `regexp`'s only own property is `lastIndex`: so
 * its `exec`, `constructor` and flags are the realm's and the realm's matcher answers for them. Then `then` with the
 * realm's i32 `js.object.regexp-global` answer, else the abort: any other own property may shadow one of them.
 */
export function ownProtocol(
  b: ObjectStaticBuilders,
  regexp: IrValueId,
  unsupported: Unsupported,
  then: (flags: IrValueId, result: IrValueId) => IrInstr[],
  result: IrValueId,
): IrInstr[] {
  const [flags, shadowed] = [b.fresh(), b.fresh()];
  return [
    realmCall("js.object.regexp-global", [regexp], flags),
    ...flagsAnswer(b, flags, REGEXP_GLOBAL_ANSWER.shadowed, shadowed),
    b.branch(
      shadowed,
      unsupported("on a RegExp with an own property besides lastIndex"),
      (r) => then(flags, r),
      result,
      CARRIER,
    ),
  ];
}

/** The continuation of {@link ownProtocol} that takes `global` or `nonGlobal` by the realm's answer for the flag. */
function byGlobal(b: ObjectStaticBuilders, global: Arm, nonGlobal: Arm) {
  return (flags: IrValueId, result: IrValueId): IrInstr[] => {
    const isGlobal = b.fresh();
    return [
      ...flagsAnswer(b, flags, REGEXP_GLOBAL_ANSWER.global, isGlobal),
      b.branch(isGlobal, global, nonGlobal, result, CARRIER),
    ];
  };
}

/** Whether the realm's i32 answer `flags` is `expected`, into `same`. */
function flagsAnswer(b: ObjectStaticBuilders, flags: IrValueId, expected: number, same: IrValueId): IrInstr[] {
  const constant = b.fresh();
  return [
    { kind: "const", value: { kind: "i32", value: expected }, result: constant, resultType: I32 },
    { kind: "binary", op: "i32.eq", lhs: flags, rhs: constant, result: same, resultType: BOOLEAN },
  ];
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

/** RequireInternalSlot(R, [[RegExpMatcher]]): `branded` where `regexp` is a realm RegExp, else `otherwise`. */
function requireRegExp(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  branded: Arm,
  otherwise: Arm,
  result: IrValueId,
): IrInstr[] {
  const isRegExp = b.fresh();
  return [...isRealmRegExp(b, instr, regexp, isRegExp), b.branch(isRegExp, branded, otherwise, result, CARRIER)];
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
    ...builtinExec(b, call.instr, call.receiver, subject, "js.object.regexp-match", [], matched),
    b.intrinsic(call.instr, "js.boolean.box", [matched], result),
  ];
}

/**
 * RegExpBuiltinExec past the brand and ToString: [[Get]] and ToNumber of `regexp`'s `lastIndex` (the realm
 * completes ToLength), then the realm's match `contract` of `subject` from it.
 */
function builtinExec<C extends MatchContract>(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  subject: IrValueId,
  contract: C,
  trailing: TrailingOperands<C>,
  result: IrValueId,
): IrInstr[] {
  const [name, key, index, start] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  return [
    b.text("lastIndex", name),
    carried(name, key),
    realmCall("js.object.get", [regexp, key, regexp], index),
    ...b.toNumber(instr, index, start),
    realmCall(contract, [regexp, subject, start, ...trailing], result),
  ];
}
