// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * String.prototype.replace (§22.1.3.19): by its search value the @@replace of a RegExp ({@link replace}) or (#7931) a
 * string search ({@link stringReplace}).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REGEXP_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { callbackCall, realmCall } from "./dynamic-realm-calls.js";
import {
  NO_EXEC_RESULT,
  SUBCLASS_MADE,
  builtinExec,
  byGlobal,
  byProtocol,
  methodAbort,
  ownProtocol,
  requireRegExp,
  unlessRecompiling,
  unlessRegExpHeir,
  unlessSubclassMade,
  type Unsupported,
} from "./dynamic-regexp-test.js";
import type { Arm } from "./dynamic-value-chains.js";
import { holdsFamily, holdsRegExpExec, mayReplaceSymbolMethod } from "./dynamic-value-kinds.js";
import { CARRIER, carried, numberConst } from "./dynamic-value-types.js";
import { functionReplacement } from "./regexp-function-replace.js";
import { replaceMatches } from "./regexp-symbol-replace.js";
import { argumentString, argumentText, holdsLiteral } from "./string-operands.js";
import { positions } from "./string-positions.js";
import { bySymbolMethod } from "./string-symbol-protocol.js";

const METHOD = "String.prototype.replace";

/** (#7931) A string search's replacement of the match at the i32 `position`: a native string handed to `insert`, or an abort. */
type StringReplacement = (position: IrValueId, insert: (text: IrValueId) => Arm) => Arm;

/**
 * String.prototype.replace past RequireObjectCoercible. A program that cannot reach Symbol.replace has the realm's @@replace
 * alone: a realm RegExp's ({@link regexpReplace}); %RegExp.prototype% as the search and an heir of it are the abort;
 * any other search value is a string search. (#8395) One that can reads the method off the search value
 * ({@link bySymbolMethod}), but for a RegExp whose protocol is the realm's, which needs no lookup. A RegExp that a class
 * made is the abort in the first and looks the method up in the second.
 */
export function replace(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const {
    instr,
    receiver,
    args: [search, replacement],
  } = call;
  const unsupported = methodAbort(b, instr, METHOD);
  const byString: Arm = (r) => stringReplace(b, call, unsupported, r);
  if (search === undefined) return byString(result);
  const symbolic: Arm = (r) => bySymbolMethod(b, instr, "replace", search, [receiver, replacement], byString, r);
  const replaceable = mayReplaceSymbolMethod(b.program.objects, "replace");
  if (!holdsFamily(b.program, "regexp")) return (replaceable ? symbolic : byString)(result);
  const inherited: Arm = (r) => {
    const object = b.holds(instr, search, ["object"]);
    const prototype = identityTest(
      b,
      instr,
      REGEXP_PROTOTYPE_ID,
      search,
      unsupported("with RegExp.prototype as the search"),
    );
    const heir: Arm = (s) => [
      ...prototype.instrs,
      b.branch(
        prototype.cond,
        prototype.answer,
        unlessRegExpHeir(b, search, unsupported, "replace", byString),
        s,
        CARRIER,
      ),
    ];
    return [...object.instrs, b.branch(object.cond, heir, byString, r, CARRIER)];
  };
  const regexp = regexpReplace(b, call, search, unsupported);
  /** `then` for a RegExp whose [[Prototype]] is the realm's, else `other`. */
  const branded = (other: Arm, then: Arm): Arm => unlessSubclassMade(b, instr, search, other, then);
  if (!replaceable)
    return requireRegExp(b, instr, search, branded(unsupported(SUBCLASS_MADE), regexp), inherited, result);
  const guarded = branded(symbolic, (r) => byProtocol(b, search, symbolic, (_, s) => regexp(s), r));
  return requireRegExp(b, instr, search, guarded, symbolic, result);
}

/**
 * (#7700) The realm RegExp `regexp`'s @@replace (§22.2.6.11). ToString(this) and IsCallable of the replacement come
 * first. A string replacement is ToString, the flags read ({@link ownProtocol}) and the realm's search loop: from 0
 * for a global RegExp, whose `lastIndex` the spec neither reads nor converts, else from ToNumber(lastIndex). (#8347) A
 * function replacement runs the specification's steps ({@link replaceMatches}); it needs the realm's `exec`, which a
 * program whose RegExp literals may need indices withholds, and the reader of an argument list, which only a program
 * whose `replace` calls may pass a function installs (`argumentLists`): elsewhere it is the abort.
 */
const regexpReplace =
  (b: ObjectStaticBuilders, call: BuiltinCall, regexp: IrValueId, unsupported: Unsupported): Arm =>
  (result) => {
    const {
      instr,
      receiver,
      args: [, replacement],
    } = call;
    const [subject, template] = [b.fresh(), b.fresh()];
    const contract = "js.object.regexp-replace";
    const fromZero: Arm = (r) => {
      const start = b.fresh();
      return [numberConst(0, start), realmCall(contract, [regexp, subject, start, template], r)];
    };
    // The realm's loop reads `global` off the matcher, the specification before it converts `lastIndex`.
    const admit = (index: IrValueId, then: Arm) => unlessRecompiling(b, instr, index, unsupported, then);
    const fromLastIndex: Arm = (r) => builtinExec(b, instr, regexp, subject, contract, [template], r, admit);
    const templated: Arm = (r) => [
      ...argumentString(b, instr, replacement, template),
      ...ownProtocol(b, regexp, unsupported, byGlobal(b, fromZero, fromLastIndex), r),
    ];
    const functional = (replaceValue: IrValueId): Arm => {
      if (!b.program.objects.argumentLists) return unsupported("with a function replacement");
      if (!holdsRegExpExec(b.program.objects)) return unsupported(`with a function replacement, ${NO_EXEC_RESULT}`);
      return replaceMatches(b, instr, regexp, subject, functionReplacement(b, instr, METHOD, replaceValue));
    };
    const conversion = argumentString(b, instr, receiver, subject);
    if (replacement === undefined) return [...conversion, ...templated(result)];
    // The kinds of a carried string literal cannot rule a function out: the arm it takes is the program's.
    const callable = b.holds(instr, replacement, ["function"]);
    return [
      ...conversion,
      ...(callable.known === false
        ? templated(result)
        : [...callable.instrs, b.branch(callable.cond, functional(replacement), templated, result, CARRIER)]),
    ];
  };

/**
 * (#7931) String.prototype.replace with a search value that is not a RegExp (§22.1.3.19 steps 3–13): the first
 * occurrence of ToString(searchValue) in ToString(this) gives way to the replacement function's answer to
 * (matched, position, string), else to GetSubstitution of the template. A string search has no captures, so a template
 * without `$` is its own substitution; one with `$` (`$&`, `$$`, ...) is the run-time abort.
 */
function stringReplace(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  unsupported: Unsupported,
  result: IrValueId,
): IrInstr[] {
  const {
    instr,
    receiver,
    args: [search, replacement],
  } = call;
  const [text, needleText, subject, needle] = Array.from({ length: 4 }, b.fresh);
  /** The string with its first occurrence of the needle replaced, else the string itself. */
  const splice =
    (replacement: StringReplacement): Arm =>
    (r) => {
      const body: IrInstr[] = [];
      const p = positions(b.fresh, body);
      const zero = p.constant(0);
      const position = b.fresh();
      body.push(realmCall("js.object.string-index-of", [subject, needle, zero], position));
      const found = p.below(p.constant(-1), position);
      const insert =
        (inserted: IrValueId): Arm =>
        (s) => {
          const halves: IrInstr[] = [];
          const q = positions(b.fresh, halves);
          const [end, length] = [q.add(position, q.length(needleText)), q.length(text)];
          const [before, after, beforeText, afterText, head, joined] = Array.from({ length: 6 }, b.fresh);
          return [
            ...halves,
            realmCall("js.object.string-substring", [subject, zero, position], before),
            realmCall("js.object.string-substring", [subject, end, length], after),
            b.intrinsic(instr, "js.value.as_string", [before], beforeText),
            b.intrinsic(instr, "js.value.as_string", [after], afterText),
            b.concat(beforeText, inserted, head),
            b.concat(head, afterText, joined),
            carried(joined, s),
          ];
        };
      return [...body, b.branch(found, replacement(position, insert), (s) => [carried(text, s)], r, CARRIER)];
    };
  const templated: Arm = (r) => {
    const [template, templateRef] = [b.fresh(), b.fresh()];
    const body: IrInstr[] = [...argumentText(b, instr, replacement, template), carried(template, templateRef)];
    const special = holdsLiteral(b, body, templateRef, "$");
    const substitute: StringReplacement = (_, insert) => (s) => [
      b.branch(
        special,
        unsupported("with a string search and a replacement template that holds '$'"),
        insert(template),
        s,
        CARRIER,
      ),
    ];
    return [...body, ...splice(substitute)(r)];
  };
  const functional = (callback: IrValueId): Arm =>
    splice((position, insert) => (s) => {
      const body: IrInstr[] = [];
      const number = positions(b.fresh, body).asNumber(position);
      const [boxed, self, answer, answerText] = Array.from({ length: 4 }, b.fresh);
      return [
        ...body,
        b.intrinsic(instr, "js.number.box", [number], boxed),
        b.intrinsic(instr, "js.value.undefined", [], self),
        ...callbackCall(b, instr, "String.prototype.replace", callback, self, [needle, boxed, subject], answer),
        ...b.stringOf(instr, answer, answerText),
        ...insert(answerText)(s),
      ];
    });
  const conversions = [
    ...argumentText(b, instr, receiver, text),
    carried(text, subject),
    ...argumentText(b, instr, search, needleText),
    carried(needleText, needle),
  ];
  if (replacement === undefined) return [...conversions, ...templated(result)];
  const callable = b.holds(instr, replacement, ["function"]);
  return [
    ...conversions,
    ...(callable.known === false
      ? templated(result)
      : [...callable.instrs, b.branch(callable.cond, functional(replacement), templated, result, CARRIER)]),
  ];
}
