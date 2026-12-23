// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The realm's RegExp methods: `test`, (#7715) `exec`, (#7700) String.prototype.replace's @@replace and (#7920, #8389)
 * @@match and @@search, for String.prototype.match and search and as RegExp.prototype's own functions. The module
 * keeps #7722's name because it is an entry of an active compiler-boundaries layer, which a rename would demote
 * (`check-compiler-boundaries.mjs`); renaming it needs a moves-aware gate. `test` is RegExpExec, which honours a
 * program's own `exec`; `exec` is RegExpBuiltinExec. All convert their strings ({@link argumentString}), brand the
 * RegExp ({@link requireRegExp}) and match from its `lastIndex` in the realm ({@link builtinExec}); `test` and `match`
 * call the built-in only where the RegExp's `exec` is the realm's own ({@link execDispatch}), and (#7826) `replace`
 * and split only where the RegExp's protocol is %RegExp.prototype%'s ({@link ownProtocol}). The realm contract
 * differs: a Boolean for `test`, the match Array or `null` for `exec` and `match`, the replaced string for `replace`.
 */
import { irClosureMethodReference } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { argumentString, holdsLiteral } from "./string-operands.js";
import { getNamed, realmCall, typeErrorAnswer, unlessUndefined } from "./dynamic-realm-calls.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import { holdsFamily, holdsRegExpExec, objectKinds } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, STRING, carried } from "./dynamic-value-types.js";
import { type Arm, I32, booleanConst, holdsObject } from "./dynamic-value-chains.js";
import { REGEXP_EXEC_ID, REGEXP_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import { unlessProxy } from "./dynamic-proxy.js";
import { proxyInvoke, whereCallableProxy } from "./dynamic-proxy-invocation.js";
import { regexpSearchResult } from "./regexp-search-result.js";
import { flagsString, globalMatch } from "./regexp-global-match.js";
import { functionReplace } from "./regexp-function-replace.js";
import { stringReplace } from "./dynamic-string-replace.js";
import type { CarrierKind } from "./dynamic-value-kinds.js";
import type { REGEXP_MATCH_CONTRACTS } from "../../runtime/contracts/native-realm-catalog.js";
import { REGEXP_GLOBAL_ANSWER } from "../../shared/contracts/regexp-global-answer.js";

type MatchContract = (typeof REGEXP_MATCH_CONTRACTS)[number];
/** The operands a match contract takes after `lastIndex`: `replace`'s template. */
type TrailingOperands<C extends MatchContract> = C extends "js.object.regexp-replace"
  ? readonly [template: IrValueId]
  : readonly [];
/** What RegExpExec takes from a program's `exec`. */
const EXEC_ANSWERS: readonly CarrierKind[] = ["null", "object", "function"];
type MatchOrSearch = "match" | "search";
/** The abort where the program's RegExps do not make the realm's exec result, which both methods read. */
const NO_EXEC_RESULT = "in a program whose RegExp literals may need indices";

/**
 * The generic RegExp `method`, which any object may receive: a receiver that is no object is the TypeError, then
 * ToString of the first argument, the subject of `body`. A Proxy, whose properties the realm's reads do not answer, is
 * the abort.
 */
const onObjectReceiver =
  (method: string, body: (b: ObjectStaticBuilders, call: BuiltinCall, subject: IrValueId) => Arm) =>
  (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] => {
    const { instr, receiver, args } = call;
    const subject = b.fresh();
    const run: Arm = (r) => [...argumentString(b, instr, args[0], subject), ...body(b, call, subject)(r)];
    const object = holdsObject(b, instr, receiver);
    return [
      ...object.instrs,
      b.branch(
        object.cond,
        unlessProxy(b, instr, receiver, `${method} on a Proxy`, () => run, CARRIER),
        (r) => typeErrorAnswer(b, instr, `${method} requires an object receiver`, r),
        result,
        CARRIER,
      ),
    ];
  };

/** RegExp.prototype.test reports whether RegExpExec returned an object. */
export const regexpTest = onObjectReceiver(
  "RegExp.prototype.test",
  (b, call, subject) => (r) =>
    execDispatch(
      b,
      call.instr,
      call.receiver,
      subject,
      (value, s) => execMatched(b, call.instr, value, s),
      (s) => requireReceiverRegExp(b, call, (t) => builtinTest(b, call, subject, t), s),
      r,
    ),
);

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
 * (§22.2.6.11) for the realm's own `exec`. ToString(this), IsCallable of `replaceValue`, then the flags read
 * ({@link ownProtocol}) and the realm's global answer ({@link byGlobal}). A string replacement is ToString, then the
 * realm's search loop: from 0 for a global RegExp, whose `lastIndex` the spec neither reads nor converts, else from
 * ToNumber(lastIndex). (#8347) A function replacement collects the realm exec's results (every match from 0, or the
 * one from `lastIndex`) and calls the function for each (`regexp-function-replace.ts`) through the dispatcher's
 * argument list; it needs the realm's `exec`, which a program whose RegExp literals may need indices withholds, and
 * the list's reader, which only a program whose `replace` calls may pass a function installs (`argumentLists`):
 * elsewhere a function replacement is the abort. (#7931) Any other search value is a string search
 * (`dynamic-string-replace.ts`), except in a program that names Symbol (any object may hold its own @@replace) and
 * for %RegExp.prototype% or an heir of it, whose @@replace is the realm's. A RegExp with an own property besides
 * `lastIndex` is the run-time abort.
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
    ...unlessSubclassMade(b, instr, search, unsupported, (s) =>
      ownProtocol(b, search, unsupported, byGlobal(b, fromZero, fromLastIndex), s),
    )(r),
  ];
  const exec: Arm = (r) => builtinExec(b, instr, search, subject, "js.object.regexp-exec", [], r);
  const functional = (replaceValue: IrValueId): Arm => {
    if (!b.program.objects.argumentLists) return unsupported("with a function replacement");
    if (!holdsRegExpExec(b.program.objects))
      return unsupported("with a function replacement, in a program whose RegExp literals may need indices");
    const gated =
      (global: Arm, nonGlobal: Arm): Arm =>
      (r) =>
        ownProtocol(b, search, unsupported, byGlobal(b, global, nonGlobal), r);
    return (r) => functionReplace(b, instr, search, subject, exec, replaceValue, gated, r);
  };
  const strings: Arm = (r) => {
    const conversion = argumentString(b, instr, receiver, subject);
    if (replacement === undefined) return [...conversion, ...replaced(r)];
    // The kinds of a carried string literal cannot rule a function out: the arm it takes is the program's.
    const callable = b.holds(instr, replacement, ["function"]);
    return [
      ...conversion,
      ...(callable.known === false
        ? replaced(r)
        : [...callable.instrs, b.branch(callable.cond, functional(replacement), replaced, r, CARRIER)]),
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
 * them, given that %RegExp.prototype% is its [[Prototype]] ({@link unlessSubclassMade}). Then `then` with the realm's
 * i32 `js.object.regexp-global` answer, else the abort: any other own property, or a changed prototype, may shadow
 * one of them.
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

/**
 * (#8441) `then` for a realm RegExp whose [[Prototype]] is %RegExp.prototype%, else the abort: a class that extends
 * RegExp makes one that inherits the class's `exec`, `constructor` and flags, which {@link ownProtocol} does not see.
 */
export function unlessSubclassMade(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  unsupported: Unsupported,
  then: Arm,
): Arm {
  const heritages = [...(b.program.objects.builtinHeritages ?? [])];
  if (!heritages.some(({ family }) => family === "regexp")) return then;
  return (r) => {
    const prototype = b.fresh();
    const own = identityTest(b, instr, REGEXP_PROTOTYPE_ID, prototype, then);
    return [
      realmCall("js.object.get-prototype-of", [regexp], prototype),
      ...own.instrs,
      b.branch(own.cond, own.answer, unsupported("on a RegExp made by a class that extends RegExp"), r, CARRIER),
    ];
  };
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
 * RegExpExec's choice: Get(R, "exec"), then where it is a callable other than the realm's own `exec`, a callable Proxy
 * included, `answer` of its result over `subject` ({@link programExec}), else `builtin` (RegExpBuiltinExec).
 */
function execDispatch(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  subject: IrValueId,
  answer: (value: IrValueId, result: IrValueId) => IrInstr[],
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
  const call: Arm = (r) => [
    {
      kind: "call",
      target: irClosureMethodReference(1),
      args: [regexp, exec, subject],
      result: r,
      resultType: CARRIER,
    },
  ];
  const unproxied: Arm = (r) => [
    ...native.instrs,
    ...b.anyKind(instr, ["function"], exec, callable),
    { kind: "unary", op: "i32.eqz", rand: native.cond, result: different, resultType: BOOLEAN },
    { kind: "binary", op: "i32.and", lhs: callable, rhs: different, result: override, resultType: BOOLEAN },
    b.branch(override, programExec(b, instr, call, answer), native.answer, r, CARRIER),
  ];
  const proxied: Arm = (r) =>
    whereCallableProxy(
      b,
      instr,
      exec,
      programExec(b, instr, proxyInvoke(b, instr, exec, [subject], regexp), answer),
      builtin,
    )(r);
  return [
    b.text("exec", name),
    carried(name, key),
    realmCall("js.object.get", [regexp, key, regexp], exec),
    ...b.answeringProxies.splitKinds(
      instr,
      exec,
      (kind) => kind === "proxy",
      proxied,
      () => unproxied,
      result,
      CARRIER,
    ),
  ];
}

/**
 * RegExpExec through a program's `exec`, called by `call` (§22.2.7.1 step 2): its object or `null` result to `answer`,
 * any other value the TypeError. A Proxy, whose properties the realm's reads do not answer, is the abort.
 */
function programExec(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  call: Arm,
  answer: (value: IrValueId, result: IrValueId) => IrInstr[],
): Arm {
  if (!b.program.objects.functions) return (r) => b.abort(instr, "RegExpExec through an unsupported builtin", r);
  const value = b.fresh();
  const checked: Arm = (r) =>
    b.splitKinds(
      instr,
      value,
      (kind) => EXEC_ANSWERS.includes(kind),
      (s) => answer(value, s),
      () => (s) => typeErrorAnswer(b, instr, "RegExp exec method must return an object or null", s),
      r,
      CARRIER,
    );
  return (r) => [
    ...call(value),
    ...unlessProxy(b, instr, value, "RegExpExec with a Proxy as its result", () => checked, CARRIER)(r),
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
  const [index, start] = [b.fresh(), b.fresh()];
  const last = getNamed(b, regexp, "lastIndex", index);
  return [
    ...last.instrs,
    last.get,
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
 * The realm's original @@`method` of the object `reg` over the string `subject`: §22.2.6.8 @@match reads the flags
 * and collects a global RegExp's matches, §22.2.6.12 @@search saves and restores lastIndex around a single RegExpExec
 * and answers the result's `index`. RegExpExec honours a program's own `exec`.
 */
function matchOrSearch(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: MatchOrSearch,
  reg: IrValueId,
  subject: IrValueId,
): Arm {
  const { instr } = call;
  const flags = b.fresh();
  const builtin: Arm = (r) =>
    requireRegExp(
      b,
      instr,
      reg,
      (v) => builtinExec(b, instr, reg, subject, "js.object.regexp-exec", [], v),
      (v) => typeErrorAnswer(b, call.instr, "RegExp exec requires a RegExp receiver", v),
      r,
    );
  const once: Arm = (r) => execDispatch(b, instr, reg, subject, (value, v) => [carried(value, v)], builtin, r);
  return (r) => {
    if (method === "search") return regexpSearchResult(b, instr, reg, once, r);
    const body = flagsString(b, instr, reg, flags);
    const global = holdsLiteral(b, body, flags, "g");
    return [...body, b.branch(global, (v) => globalMatch(b, instr, reg, subject, flags, once, v), once, r, CARRIER)];
  };
}

/** (#8389) RegExp.prototype[@@match] and [@@search] as the realm's functions. */
export const regexpSymbolMatchOrSearch = (method: MatchOrSearch) => {
  const name = `RegExp.prototype[Symbol.${method}]`;
  return onObjectReceiver(name, (b, call, subject) =>
    holdsRegExpExec(b.program.objects)
      ? matchOrSearch(b, call, method, call.receiver, subject)
      : methodAbort(b, call.instr, name)(NO_EXEC_RESULT),
  );
};

/**
 * With the realm's original @@match and @@search, both string methods select the same receiver and perform the same
 * {@link matchOrSearch}: the pattern where it holds the original method, else a RegExp made of it.
 */
export function regexpMatchOrSearch(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: MatchOrSearch,
  result: IrValueId,
): IrInstr[] {
  const {
    instr,
    receiver,
    args: [pattern],
  } = call;
  const unsupported = methodAbort(b, instr, `String.prototype.${method}`);
  if (b.program.objects.namesSymbol) return unsupported(`in a program that may override Symbol.${method}`)(result);
  if (!holdsRegExpExec(b.program.objects)) return unsupported(NO_EXEC_RESULT)(result);
  const [subject, reg] = [b.fresh(), b.fresh()];
  const match = matchOrSearch(b, call, method, reg, subject);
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
  if (pattern === undefined) return [...argumentString(b, instr, receiver, subject), ...fresh(reg), ...match(result)];
  const defaultMatch = b.fresh();
  return [
    ...hasDefaultRegExpMatch(b, instr, pattern, defaultMatch),
    ...argumentString(b, instr, receiver, subject),
    b.branch(defaultMatch, (v) => [carried(pattern, v)], fresh, reg, CARRIER),
    ...match(result),
  ];
}
