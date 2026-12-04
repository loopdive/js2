// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's RegExp methods: `test`, (#7715) `exec` and (#7700) String.prototype.replace's @@replace. The module
 * keeps #7722's name because it is an entry of an active compiler-boundaries layer, which a rename would demote
 * (`check-compiler-boundaries.mjs`); renaming it needs a moves-aware gate. `test` is RegExpExec, which honours a
 * program's own `exec`; `exec` is RegExpBuiltinExec. All convert their strings ({@link stringArgument}), brand the
 * RegExp ({@link requireRegExp}) and match from its `lastIndex` in the realm ({@link builtinExec}); `test` and `replace` call
 * the built-in only where the RegExp's `exec` is the realm's own ({@link execDispatch}). The realm contract differs: a
 * Boolean for `test`, the match Array or `null` for `exec`, the replaced string for `replace`.
 */
import { globalMatch, hasFlag } from "./regexp-global-match.js";
import { holdsRegExpExec } from "./dynamic-value-kinds.js";
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, typeErrorThen, unlessUndefined } from "./dynamic-realm-calls.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import { IS_OBJECT, holdsFamily } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, STRING, carried } from "./dynamic-value-types.js";
import { I32, booleanConst } from "./dynamic-value-chains.js";
import { REGEXP_EXEC_ID } from "./builtin-prototype-keys.js";
import { REGEXP_PROTOTYPE_ID, type REGEXP_MATCH_CONTRACTS } from "../../runtime/contracts/native-realm-catalog.js";
import { REGEXP_GLOBAL_ANSWER } from "../../shared/contracts/regexp-global-answer.js";

type Arm = (result: IrValueId) => IrInstr[];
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
 * `replaceValue`, the flags read (`js.object.regexp-global`), the `exec` read, then the realm's search loop: from 0
 * for a global RegExp, whose `lastIndex` the spec neither reads nor converts, else from ToNumber(lastIndex). Any other
 * search value (a string search, a program's Symbol.replace), a function replacement, a RegExp with an own property
 * besides `lastIndex` (which may shadow a flag), and a program's own `exec` are the run-time abort.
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
  const [subject, template] = [b.fresh(), b.fresh()];
  const [flags, shadowed, isGlobal] = [b.fresh(), b.fresh(), b.fresh()];
  const overridden = unsupported("through a RegExp whose exec the program replaced");
  const contract = "js.object.regexp-replace";
  /** Whether the realm's i32 answer `flags` is `expected`. */
  const answerIs = (expected: number, same: IrValueId): IrInstr[] => {
    const constant = b.fresh();
    return [
      { kind: "const", value: { kind: "i32", value: expected }, result: constant, resultType: I32 },
      { kind: "binary", op: "i32.eq", lhs: flags, rhs: constant, result: same, resultType: BOOLEAN },
    ];
  };
  const fromZero: Arm = (r) => {
    const start = b.fresh();
    return [
      { kind: "const", value: { kind: "f64", value: 0 }, result: start, resultType: F64 },
      realmCall(contract, [search, subject, start, template], r),
    ];
  };
  const builtin: Arm = (r) => [
    ...answerIs(REGEXP_GLOBAL_ANSWER.global, isGlobal),
    b.branch(isGlobal, fromZero, (s) => builtinExec(b, instr, search, subject, contract, [template], s), r, CARRIER),
  ];
  const replaced: Arm = (r) => [
    ...stringArgument(b, instr, replacement, template),
    realmCall("js.object.regexp-global", [search], flags),
    ...answerIs(REGEXP_GLOBAL_ANSWER.shadowed, shadowed),
    b.branch(
      shadowed,
      unsupported("on a RegExp with an own property besides lastIndex"),
      (s) => execDispatch(b, instr, search, (_, t) => overridden(t), builtin, s),
      r,
      CARRIER,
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

/**
 * In the realm that cannot name Symbol.match, the original @@match method is
 * present on %RegExp.prototype% itself and on ordinary objects inheriting it.
 * A program can inherit this method without allocating a branded RegExp.
 */
export function hasDefaultRegExpMatch(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  pattern: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [object, prototype, same, inherited] = Array.from({ length: 4 }, b.fresh);
  return [
    ...b.anyKind(instr, ["object"], pattern, object),
    b.branch(
      object,
      (r) => [
        ...b.realmIntrinsic(REGEXP_PROTOTYPE_ID, prototype),
        b.intrinsic(instr, "js.value.strict_eq", [pattern, prototype], same),
        realmCall("js.object.inherits", [pattern, prototype], inherited),
        { kind: "binary", op: "i32.or", lhs: same, rhs: inherited, result: r, resultType: BOOLEAN },
      ],
      (r) => [booleanConst(false, r)],
      result,
      BOOLEAN,
    ),
  ];
}

/** String.prototype.match for the default @@match protocol with RegExp operands. Read the
 * flags and exec from the live receiver after converting the subject. */
export function regexpStringMatch(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [pattern],
  } = call;
  const unsupported = (r: IrValueId) => b.abort(instr, "String.prototype.match outside the default RegExp protocol", r);
  if (b.program.objects.namesSymbol || !holdsRegExpExec(b.program.objects)) return unsupported(result);
  const [uncoercible, subject, name, key, flags, text, ref, reg] = Array.from({ length: 8 }, () => b.fresh());
  const overridden = (exec: IrValueId, r: IrValueId): IrInstr[] => {
    if (!b.program.objects.functions) return unsupported(r);
    const [value, valid] = [b.fresh(), b.fresh()];
    return [
      {
        kind: "call",
        target: irClosureMethodReference(1),
        args: [reg, exec, subject],
        result: value,
        resultType: CARRIER,
      },
      ...b.anyKind(instr, ["null", ...OBJECT_KINDS], value, valid),
      b.branch(
        valid,
        (v) => [carried(value, v)],
        (v) => regexpTypeError(b, call, "RegExp exec method must return an object or null", v),
        r,
        CARRIER,
      ),
    ];
  };
  const builtin: Arm = (r) =>
    requireRegExp(
      b,
      instr,
      reg,
      (v) => builtinExec(b, instr, reg, subject, "js.object.regexp-exec", [], v),
      (v) => regexpTypeError(b, call, "RegExp exec requires a RegExp receiver", v),
      r,
    );
  const once: Arm = (r) => execDispatch(b, instr, reg, overridden, builtin, r);
  const match: Arm = (r) => {
    const body: IrInstr[] = [
      b.text("flags", name),
      carried(name, key),
      realmCall("js.object.get", [reg, key, reg], flags),
      ...b.stringOf(instr, flags, text),
      carried(text, ref),
    ];
    const global = hasFlag(b, body, ref, "g");
    return [...body, b.branch(global, (v) => globalMatch(b, instr, reg, subject, ref, once, v), once, r, CARRIER)];
  };
  const fresh: Arm = (r) => {
    const [source, empty, sourceRef, flagsRef, made, outside] = Array.from({ length: 6 }, b.fresh);
    return [
      ...unlessUndefined(
        b,
        instr,
        pattern,
        { absent: (v) => [b.text("", v)], present: (x) => (v) => b.stringOf(instr, x, v) },
        source,
        STRING,
      ),
      carried(source, sourceRef),
      b.text("", empty),
      carried(empty, flagsRef),
      realmCall("js.object.construct-regexp", [sourceRef, flagsRef], made),
      { kind: "unary", op: "ref.is_null", rand: made, result: outside, resultType: BOOLEAN },
      b.branch(outside, unsupported, (v) => [carried(made, v)], r, CARRIER),
    ];
  };
  const defaultMatch = b.fresh();
  const run: Arm = (r) => [
    ...(pattern === undefined ? [] : hasDefaultRegExpMatch(b, instr, pattern, defaultMatch)),
    ...stringArgument(b, instr, receiver, subject),
    ...(pattern === undefined
      ? fresh(reg)
      : [b.branch(defaultMatch, (v) => [carried(pattern, v)], fresh, reg, CARRIER)]),
    ...match(r),
  ];
  return [
    ...b.anyKind(instr, ["null", "undefined"], receiver, uncoercible),
    b.branch(
      uncoercible,
      (r) => regexpTypeError(b, call, "String.prototype.match called on null or undefined", r),
      run,
      result,
      CARRIER,
    ),
  ];
}
