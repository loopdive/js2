// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * String.prototype.replace (§22.1.3.19) and (#8429) replaceAll (§22.1.3.20): by the search value the @@replace of a
 * RegExp ({@link bySearchValue}) or (#7931) a string search (`string-search-replace.ts`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REGEXP_PROTOTYPE_ID } from "./builtin-prototype-keys.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { identityTest } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, whereInherits } from "./dynamic-realm-calls.js";
import {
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
import { holdsFamily, mayReplaceSymbolMethod } from "./dynamic-value-kinds.js";
import { CARRIER, numberConst } from "./dynamic-value-types.js";
import { callsReplacers, functionReplacement } from "./regexp-function-replace.js";
import { regexpSymbolReplace, replaceMatches } from "./regexp-symbol-replace.js";
import { requireGlobal } from "./is-regexp.js";
import { argumentString } from "./string-operands.js";
import { replaceEvery, replaceFirst } from "./string-search-replace.js";
import { bySymbolMethod } from "./string-symbol-protocol.js";

/** String.prototype.replace past RequireObjectCoercible. */
export const replace = (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] =>
  bySearchValue(b, call, "String.prototype.replace", replaceFirst, result);

/** String.prototype.replaceAll past RequireObjectCoercible: `replace`, but a RegExp must be global (step 2.b). */
export function replaceAll(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const method = "String.prototype.replaceAll";
  return [
    ...requireGlobal(b, call.instr, method, call.args[0]),
    ...bySearchValue(b, call, method, replaceEvery, result),
  ];
}

/**
 * What replaces in `call` to `method`, a string search being `searchString`. A program without a lookup of
 * Symbol.replace ({@link mayReplaceSymbolMethod}) has the realm's @@replace alone: a realm RegExp's ({@link
 * regexpReplace}); %RegExp.prototype% as the search and an heir of it are the abort; any other search value is a
 * string search. (#8395) One with it reads the method off the search value ({@link bySymbolMethod}), but for a RegExp
 * whose protocol is the realm's, which needs no lookup. A RegExp with another prototype runs the steps of the realm's
 * @@replace in the first, where it inherits them, and looks the method up in the second.
 */
function bySearchValue(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: string,
  searchString: typeof replaceFirst,
  result: IrValueId,
): IrInstr[] {
  const {
    instr,
    receiver,
    args: [search, replacement],
  } = call;
  const unsupported = methodAbort(b, instr, method);
  const byString: Arm = (r) => searchString(b, call, method, r);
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
  const regexp = regexpReplace(b, call, method, search, unsupported);
  /** `then` for a RegExp whose [[Prototype]] is the realm's, else `other`. */
  const branded = (other: Arm, then: Arm): Arm => unlessSubclassMade(b, instr, search, other, then);
  if (!replaceable) {
    // An heir finds the realm's @@replace, whose steps read what the RegExp's own chain shadows.
    const steps: Arm = (r) => regexpSymbolReplace(b, { ...call, receiver: search, args: [receiver, replacement] }, r);
    const heir = whereInherits(b, search, (r) => b.realmIntrinsic(REGEXP_PROTOTYPE_ID, r), steps, byString, CARRIER);
    return requireRegExp(b, instr, search, branded(heir, regexp), inherited, result);
  }
  const guarded = branded(symbolic, (r) => byProtocol(b, search, symbolic, (_, s) => regexp(s), r));
  return requireRegExp(b, instr, search, guarded, symbolic, result);
}

/**
 * (#7700) The realm RegExp `regexp`'s @@replace (§22.2.6.11). ToString(this) and IsCallable of the replacement come
 * first. A string replacement is ToString, the flags read ({@link ownProtocol}) and the realm's search loop: from 0
 * for a global RegExp, whose `lastIndex` the spec neither reads nor converts, else from ToNumber(lastIndex). (#8347) A
 * function replacement runs the specification's steps ({@link replaceMatches}); it needs an argument list
 * ({@link callsReplacers}): elsewhere it is the abort.
 */
const regexpReplace =
  (b: ObjectStaticBuilders, call: BuiltinCall, method: string, regexp: IrValueId, unsupported: Unsupported): Arm =>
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
      if (!callsReplacers(b.program)) return unsupported("with a function replacement");
      return replaceMatches(b, instr, regexp, subject, functionReplacement(b, instr, method, replaceValue));
    };
    const conversion = argumentString(b, instr, receiver, subject);
    if (replacement === undefined) return [...conversion, ...templated(result)];
    // The kinds of a carried string literal cannot rule a function out: the arm it takes is the program's.
    const callable = b.callable(instr, replacement);
    return [
      ...conversion,
      ...(callable.known === false
        ? templated(result)
        : [...callable.instrs, b.branch(callable.cond, functional(replacement), templated, result, CARRIER)]),
    ];
  };
