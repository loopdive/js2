// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's RegExp methods: `test`, (#7715) `exec`, (#7700) String.prototype.replace's @@replace and (#7920)
 * String.prototype.match's @@match. The module keeps #7722's name because it is an entry of an active
 * compiler-boundaries layer, which a rename would demote (`check-compiler-boundaries.mjs`); renaming it needs a
 * moves-aware gate. `test` is RegExpExec, which honours a program's own `exec`; `exec` is RegExpBuiltinExec. All
 * convert their strings ({@link argumentString}), brand the RegExp ({@link requireRegExp}) and match from its
 * `lastIndex` in the realm ({@link builtinExec}); `test` and `match` call the built-in only where the RegExp's `exec`
 * is the realm's own ({@link execDispatch}), and (#7826) `replace` and split only where the RegExp's protocol is
 * %RegExp.prototype%'s ({@link ownProtocol}). The realm contract differs: a Boolean for `test`, the match Array or
 * `null` for `exec` and `match`, the replaced string for `replace`.
 */
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentString, holdsLiteral } from "./string-operands.js";
import { unmodelledKeyPath, wellKnownSymbolGet } from "./dynamic-member-access.js";
import { wellKnownSymbol } from "./dynamic-symbol.js";
import { callbackCall, realmCall, typeErrorAnswer, unlessUndefined } from "./dynamic-realm-calls.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import { holdsFamily, holdsRegExpExec, objectKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, STRING, carried } from "./dynamic-value-types.js";
import { type Arm, I32, booleanConst, holdsObject } from "./dynamic-value-chains.js";
import { REGEXP_EXEC_ID, REGEXP_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import { regexpSearchResult } from "./regexp-search-result.js";
import { globalMatch } from "./regexp-global-match.js";
import { stringReplace } from "./dynamic-string-replace.js";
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
  const incompatible = (r: IrValueId): IrInstr[] =>
    typeErrorAnswer(b, call.instr, "RegExp.prototype.test requires an object receiver", r);
  const object: Arm = (r) => {
    const subject = b.fresh();
    return [
      ...argumentString(b, instr, args[0], subject),
      ...execDispatch(
        b,
        instr,
        receiver,
        (exec, s) => programExec(b, call, receiver, exec, subject, (value, t) => execMatched(b, instr, value, t), s),
        (s) => requireReceiverRegExp(b, call, (t) => builtinTest(b, call, subject, t), s),
        r,
      ),
    ];
  };
  const isObject = holdsObject(b, instr, receiver);
  return [...isObject.instrs, b.branch(isObject.cond, object, incompatible, result, CARRIER)];
}

/** RegExp.prototype.exec is RegExpBuiltinExec on a branded receiver: the brand, then ToString, then the match. */
export function regexpExec(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const subject = b.fresh();
  return requireReceiverRegExp(
    b,
    call,
    (r) => [
      ...argumentString(b, call.instr, call.args[0], subject),
      ...builtinExec(b, call.instr, call.receiver, subject, "js.object.regexp-exec", [], r),
    ],
    result,
  );
}

/**
 * (#7700) String.prototype.replace past RequireObjectCoercible: where `searchValue` is a realm RegExp, its @@replace
 * (§22.2.6.11) for the realm's own `exec` and a string replacement. ToString(this), IsCallable then ToString of
 * `replaceValue`, the flags read ({@link ownProtocol}), then the realm's search loop: from 0 for a global RegExp, whose
 * `lastIndex` the spec neither reads nor converts, else from ToNumber(lastIndex). (#7931) Any other search value is a
 * string search (`dynamic-string-replace.ts`), except in a program that names Symbol (any object may hold its own
 * @@replace) and for %RegExp.prototype% or an heir of it, whose @@replace is the realm's. A function replacement of a
 * RegExp search and a RegExp with an own property besides `lastIndex` are the run-time abort.
 */
export function regexpReplace(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [search, replacement],
  } = call;
  const unsupported = methodAbort(b, instr, "String.prototype.replace");
  // (#7931) Where the program names Symbol, any search object may hold its own @@replace.
  const notRegExp: Arm = b.program.objects.namesSymbol
    ? unsupported("with a search value that is not a RegExp, in a program that names Symbol")
    : (r) => stringReplace(b, call, unsupported, r);
  if (search === undefined || !holdsFamily(b.program, "regexp")) return notRegExp(result);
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
    ...argumentString(b, instr, replacement, template),
    ...ownProtocol(b, search, unsupported, byGlobal(b, fromZero, fromLastIndex), r),
  ];
  const strings: Arm = (r) => {
    const conversion = argumentString(b, instr, receiver, subject);
    if (replacement === undefined) return [...conversion, ...replaced(r)];
    const callable = b.fresh();
    return [
      ...conversion,
      ...b.anyKind(instr, ["function"], replacement, callable),
      b.branch(callable, unsupported("with a function replacement"), replaced, r, CARRIER),
    ];
  };
  const prototype = identityTest(
    b,
    instr,
    REGEXP_PROTOTYPE_ID,
    search,
    unsupported("with RegExp.prototype as the search"),
  );
  const unbranded: Arm = (r) => {
    const object = b.holds(instr, search, ["object"]);
    const heir: Arm = (s) => [
      ...prototype.instrs,
      b.branch(
        prototype.cond,
        prototype.answer,
        unlessRegExpHeir(b, search, unsupported, "replace", notRegExp),
        s,
        CARRIER,
      ),
    ];
    return [...object.instrs, b.branch(object.cond, heir, notRegExp, r, CARRIER)];
  };
  return requireRegExp(b, instr, search, strings, unbranded, result);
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
 * (#7826) The RegExp protocol of a realm RegExp `regexp` is %RegExp.prototype%'s while no write has changed that
 * object ((#8150) the realm's answer reads its guard mark: `NativeRealmIntrinsic.guarded`) and `regexp`'s only own
 * property is `lastIndex`: so its `exec`, `constructor` and flags are the realm's and the realm's matcher answers for
 * them. Then `then` with the realm's i32 `js.object.regexp-global` answer, else the abort: any other own property, or
 * a changed prototype, may shadow one of them.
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

/**
 * (#8056) IsRegExp(`value`) (§7.2.8) is `method`'s TypeError, else `plain`. Only an object can be one. Where the program
 * names Symbol, any object may hold its own @@match, which decides first: the abort. Otherwise {@link isRegExp} decides,
 * and without the RegExp family no object is one.
 */
export function unlessIsRegExp(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  method: string,
  value: IrValueId | undefined,
  plain: Arm,
): Arm {
  if (value === undefined || objectKinds(b.kinds.kindsOf(value)).length === 0) return plain;
  if (b.program.objects.namesSymbol)
    return (r) => {
      const object = holdsObject(b, instr, value);
      const ownMatch = methodAbort(
        b,
        instr,
        method,
      )("with an object argument where the program may define its @@match");
      return [...object.instrs, b.branch(object.cond, ownMatch, plain, r, CARRIER)];
    };
  if (!holdsFamily(b.program, "regexp")) return plain;
  const regexp: Arm = (r) =>
    typeErrorAnswer(b, instr, `First argument to ${method} must not be a regular expression`, r);
  return (r) => {
    const [branded, matches] = [b.fresh(), b.fresh()];
    return [...isRegExp(b, instr, value, branded, matches), b.branch(matches, regexp, plain, r, CARRIER)];
  };
}

/**
 * `plain` where `value`, an object that is no realm RegExp, does not inherit %RegExp.prototype%; an heir's
 * @@`protocol` is the realm's, which needs a RegExp `this`: the abort.
 */
export function unlessRegExpHeir(
  b: ObjectStaticBuilders,
  value: IrValueId,
  unsupported: Unsupported,
  protocol: string,
  plain: Arm,
): Arm {
  return (r) => {
    const [prototype, inherits] = [b.fresh(), b.fresh()];
    return [
      ...b.realmIntrinsic(REGEXP_PROTOTYPE_ID, prototype),
      realmCall("js.object.inherits", [value, prototype], inherits),
      b.branch(
        inherits,
        unsupported(`with an object that inherits RegExp.prototype's @@${protocol}`),
        plain,
        r,
        CARRIER,
      ),
    ];
  };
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

/**
 * RegExpExec through the program's callable `exec` of `regexp` (§22.2.7.1 steps 2–3): its object or `null` result to
 * `answer`, any other value the TypeError.
 */
function programExec(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  regexp: IrValueId,
  exec: IrValueId,
  subject: IrValueId,
  answer: (value: IrValueId, result: IrValueId) => IrInstr[],
  result: IrValueId,
): IrInstr[] {
  const { instr } = call;
  if (!b.program.objects.functions) return b.abort(instr, "RegExpExec through an unsupported builtin", result);
  const [value, valid] = [b.fresh(), b.fresh()];
  return [
    {
      kind: "call",
      target: irClosureMethodReference(1),
      args: [regexp, exec, subject],
      result: value,
      resultType: CARRIER,
    },
    ...b.anyKind(instr, ["null", ...OBJECT_KINDS], value, valid),
    b.branch(
      valid,
      (r) => answer(value, r),
      (r) => typeErrorAnswer(b, call.instr, "RegExp exec method must return an object or null", r),
      result,
      CARRIER,
    ),
  ];
}

/** `test`'s answer for RegExpExec's `value`: whether it is not `null`, boxed. */
function execMatched(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const [isNull, matched] = [b.fresh(), b.fresh()];
  return [
    ...b.anyKind(instr, ["null"], value, isNull),
    { kind: "unary", op: "i32.eqz", rand: isNull, result: matched, resultType: BOOLEAN },
    b.intrinsic(instr, "js.boolean.box", [matched], result),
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
  const incompatible: Arm = (r) => typeErrorAnswer(b, call.instr, "RegExp exec requires a RegExp receiver", r);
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
 * IsRegExp(`value`) (§7.2.8) into `result` in the realm that cannot name Symbol.match, and whether `value` is a realm
 * RegExp into `branded`: the original @@match is present on a realm RegExp, on %RegExp.prototype% itself and on an
 * ordinary object inheriting it, which a program reaches without allocating a branded RegExp.
 */
export function isRegExp(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  branded: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const inherited = b.fresh();
  return [
    ...isRealmRegExp(b, instr, value, branded),
    ...hasDefaultRegExpMatch(b, instr, value, inherited),
    { kind: "binary", op: "i32.or", lhs: branded, rhs: inherited, result, resultType: BOOLEAN },
  ];
}

/** Whether `pattern` is %RegExp.prototype% or an object inheriting it, into `result`. */
function hasDefaultRegExpMatch(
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

/**
 * With the realm's original @@match and @@search, both string methods select the same receiver and perform the same
 * RegExpExec. Only @@match reads flags and collects global matches. @@search saves and restores lastIndex around
 * a single execution and returns the index property of the result.
 */
export function regexpMatchOrSearch(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: "match" | "search",
  result: IrValueId,
): IrInstr[] {
  const {
    instr,
    receiver,
    args: [pattern],
  } = call;
  const unsupported = methodAbort(b, instr, `String.prototype.${method}`);
  if (!holdsRegExpExec(b.program.objects))
    return unsupported("in a program whose RegExp literals may need indices")(result);
  const [subject, reg] = [b.fresh(), b.fresh()];
  const match: Arm = (r) => runRegExpProtocol(b, call, method, reg, subject, r);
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
      b.branch(
        outside,
        unsupported("with a pattern outside the run-time compiler"),
        (v) => [carried(made, v)],
        r,
        CARRIER,
      ),
    ];
  };
  if (b.program.objects.namesSymbol) return stringProtocol(b, call, method, subject, reg, fresh, result);
  if (pattern === undefined) return [...argumentString(b, instr, receiver, subject), ...fresh(reg), ...match(result)];
  const defaultMatch = b.fresh();
  return [
    ...hasDefaultRegExpMatch(b, instr, pattern, defaultMatch),
    ...argumentString(b, instr, receiver, subject),
    b.branch(defaultMatch, (v) => [carried(pattern, v)], fresh, reg, CARRIER),
    ...match(result),
  ];
}

/** GetMethod precedes ToString. A missing method instead requires Invoke on the fresh RegExp,
 * whose prototype may have changed during either string conversion. Primitive patterns skip GetMethod. */
function stringProtocol(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: "match" | "search",
  subject: IrValueId,
  reg: IrValueId,
  fresh: Arm,
  result: IrValueId,
): IrInstr[] {
  const {
    instr,
    receiver,
    args: [pattern],
  } = call;
  const key = b.fresh();
  const lookup = (recv: IrValueId, r: IrValueId): IrInstr[] => {
    const path = unmodelledKeyPath(b, instr, recv, key, false);
    return [
      ...path.instrs,
      b.branch(
        path.unmodelled,
        (s) => b.abort(instr, "unresolved RegExp symbol lookup", s),
        (s) => wellKnownSymbolGet(b.memberAccess, instr, recv, method, key, s),
        r,
        CARRIER,
      ),
    ];
  };
  const invoke = (fn: IrValueId, self: IrValueId, arg: IrValueId, r: IrValueId) =>
    b.splitKinds(
      instr,
      fn,
      (k) => k === "function",
      (s) => callbackCall(b, instr, "String.prototype." + method, fn, self, [arg], s),
      () => (s) => typeErrorAnswer(b, instr, "RegExp symbol method is not callable", s),
      r,
      CARRIER,
      b.admitted,
    );
  const fallback: Arm = (r) => {
    const fn = b.fresh();
    return [
      ...argumentString(b, instr, receiver, subject),
      ...fresh(reg),
      ...lookup(reg, fn),
      ...invoke(fn, reg, subject, r),
    ];
  };
  const begin = wellKnownSymbol(b, method, key);
  if (pattern === undefined) return [...begin, ...fallback(result)];
  const [fn, absent] = [b.fresh(), b.fresh()];
  return [
    ...begin,
    ...b.splitKinds(
      instr,
      pattern,
      (k) => k === "object" || k === "function",
      (s) => lookup(pattern, s),
      () => (s) => [b.intrinsic(instr, "js.value.undefined", [], s)],
      fn,
      CARRIER,
    ),
    ...b.anyKind(instr, ["undefined", "null"], fn, absent),
    b.branch(absent, fallback, (r) => invoke(fn, pattern, receiver, r), result, CARRIER),
  ];
}

/** RegExpExec with the currently installed exec, shared by string and symbol entry points. */
function execOnce(b: ObjectStaticBuilders, call: BuiltinCall, reg: IrValueId, subject: IrValueId): Arm {
  const { instr } = call;
  const builtin: Arm = (r) =>
    requireRegExp(
      b,
      instr,
      reg,
      (v) => builtinExec(b, instr, reg, subject, "js.object.regexp-exec", [], v),
      (v) => typeErrorAnswer(b, call.instr, "RegExp exec requires a RegExp receiver", v),
      r,
    );
  return (r) =>
    execDispatch(
      b,
      instr,
      reg,
      (exec, v) => programExec(b, call, reg, exec, subject, (value, t) => [carried(value, t)], v),
      builtin,
      r,
    );
}

/** Both entry points use the same flags lookup and live RegExpExec loop. */
function runRegExpProtocol(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: "match" | "search",
  reg: IrValueId,
  subject: IrValueId,
  r: IrValueId,
): IrInstr[] {
  const { instr } = call;
  const once = execOnce(b, call, reg, subject);
  if (method === "search") return regexpSearchResult(b, instr, reg, once, r);
  const [name, key, flags, text, ref] = Array.from({ length: 5 }, b.fresh);
  const body: IrInstr[] = [
    b.text("flags", name),
    carried(name, key),
    realmCall("js.object.get", [reg, key, reg], flags),
    ...b.stringOf(instr, flags, text),
    carried(text, ref),
  ];
  const global = holdsLiteral(b, body, ref, "g");
  return [...body, b.branch(global, (v) => globalMatch(b, instr, reg, subject, ref, once, v), once, r, CARRIER)];
}

export function regexpSymbolMatch(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  return symbolProtocol(b, call, "match", result);
}

export function regexpSymbolSearch(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  return symbolProtocol(b, call, "search", result);
}

/** The symbol methods accept any object with a suitable exec. */
function symbolProtocol(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: "match" | "search",
  result: IrValueId,
): IrInstr[] {
  const { instr, receiver, args } = call;
  const object = holdsObject(b, instr, receiver);
  const run: Arm = (r) => {
    if (!holdsRegExpExec(b.program.objects))
      return b.abort(instr, "RegExp " + method + " with unavailable match indices", r);
    const subject = b.fresh();
    return [...argumentString(b, instr, args[0], subject), ...runRegExpProtocol(b, call, method, receiver, subject, r)];
  };
  return [
    ...object.instrs,
    b.branch(
      object.cond,
      run,
      (r) => typeErrorAnswer(b, instr, "RegExp " + method + " requires an object receiver", r),
      result,
      CARRIER,
    ),
  ];
}
