// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** RegExp(pattern, flags) and new RegExp(pattern, flags), ECMAScript §22.2.4.1. */
import { REGEXP_ID } from "../../runtime/contracts/native-realm-catalog.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { getNamed, realmCall, unlessUndefined, type RealmConstruction } from "./dynamic-realm-calls.js";
import { isRegExp } from "./is-regexp.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, holdsFamily, mayReplaceSymbolMethod } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, STRING, booleanConst, carried } from "./dynamic-value-types.js";

/** RegExpInitialize's ToString of `value` into the carrier `result`: "" where it is absent or `undefined`. */
function initializerString(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const text = b.fresh();
  const absent: Arm = (r) => [b.text("", r)];
  const present =
    (held: IrValueId): Arm =>
    (r) =>
      b.stringOf(instr, held, r);
  return [...unlessUndefined(b, instr, value, { absent, present }, text, STRING), carried(text, result)];
}

/** RegExp(pattern, flags) or `new RegExp(pattern, flags)` of evaluated arguments; only the call may answer `pattern`. */
export const dynamicRegExpConstruction = (
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] => regExpOf(b, instr, args, instr.kind === "call")(instr.result!);

/** (#8411) Construct(%RegExp%, « `pattern`, `flags` »), a built-in's own step. */
export const constructRegExp = (b: ObjectStaticBuilders, instr: IrInstr, pattern: IrValueId, flags: IrValueId): Arm =>
  regExpOf(b, instr, [pattern, flags], false);

/** `answer` of the realm's new RegExp of `slots`, else `outside`: the run-time compiler refuses the pattern. */
const compiled =
  (
    b: ObjectStaticBuilders,
    slots: readonly [source: IrValueId, flags: IrValueId],
    outside: Arm,
    answer: (made: IrValueId) => Arm,
  ): Arm =>
  (result) => {
    const [made, refused] = [b.fresh(), b.fresh()];
    return [
      realmCall("js.object.construct-regexp", slots, made),
      { kind: "unary", op: "ref.is_null", rand: made, result: refused, resultType: BOOLEAN },
      b.branch(refused, outside, answer(made), result, CARRIER),
    ];
  };

/**
 * RegExpCreate(`pattern`, `flags`) (§22.2.3.1): RegExpInitialize with ToString of the pattern, "" where it is
 * `undefined`, and no look at whether it is a RegExp. `outside` answers a pattern the run-time compiler refuses.
 */
export const regExpCreate =
  (b: ObjectStaticBuilders, instr: IrInstr, pattern: IrValueId | undefined, flags: string, outside: Arm): Arm =>
  (result) => {
    const [flagText, sourceRef, flagsRef] = Array.from({ length: 3 }, b.fresh);
    return [
      ...initializerString(b, instr, pattern, sourceRef),
      b.text(flags, flagText),
      carried(flagText, flagsRef),
      ...compiled(b, [sourceRef, flagsRef], outside, (made) => (r) => [carried(made, r)])(result),
    ];
  };

/**
 * The realm's new RegExp, which is `undefined` for a `d` flag where the realm builds no indices: (#8903) no literal of
 * the source has that flag.
 */
const builtWithIndices =
  (b: ObjectStaticBuilders, instr: IrInstr) =>
  (made: IrValueId): Arm => {
    const built: Arm = (r) => [carried(made, r)];
    if (!holdsFamily(b.program, "regexp") || b.program.objects.regexpIndices) return built;
    const unbuilt = b.fresh();
    return (r) => [
      ...b.anyKind(instr, ["undefined"], made, unbuilt),
      b.branch(unbuilt, (s) => b.abort(instr, "RegExp whose exec result needs indices (d flag)", s), built, r, CARRIER),
    ];
  };

/** The realm's RegExp of `source`, a string or a RegExp whose slots it copies, and `flagText`, a string or `undefined`. */
function realmRegExp(b: ObjectStaticBuilders, instr: IrInstr, source: IrValueId, flagText: IrValueId): Arm {
  const outside: Arm = (r) => b.abort(instr, "RegExp pattern outside the run-time compiler", r);
  return compiled(b, [source, flagText], outside, builtWithIndices(b, instr));
}

/** RegExpInitialize of a new RegExp: ToString of the pattern, then of the flags, "" for `undefined`. */
export const initializeRegExp =
  (b: ObjectStaticBuilders, instr: IrInstr, pattern: IrValueId | undefined, flags: IrValueId | undefined): Arm =>
  (r) => {
    const [source, flagText] = [b.fresh(), b.fresh()];
    return [
      ...initializerString(b, instr, pattern, source),
      ...initializerString(b, instr, flags, flagText),
      ...realmRegExp(b, instr, source, flagText)(r),
    ];
  };

/**
 * A new RegExp from the slots of the realm RegExp `pattern`, with its flags where `flags` is `undefined`. The slots are
 * read before `flags` is converted, whose code may call `compile`: such a program converts them past a copy.
 */
export const copyRegExp =
  (b: ObjectStaticBuilders, instr: IrInstr, pattern: IrValueId, flags: IrValueId | undefined): Arm =>
  (r) => {
    const flagText = b.fresh();
    const held = flags !== undefined && b.program.objects.recompilesRegExp ? b.fresh() : pattern;
    const own = b.fresh();
    return [
      ...(held === pattern
        ? []
        : [
            b.intrinsic(instr, "js.value.undefined", [], own),
            realmCall("js.object.construct-regexp", [pattern, own], held),
          ]),
      ...unlessUndefined(
        b,
        instr,
        flags,
        {
          absent: (s) => [b.intrinsic(instr, "js.value.undefined", [], s)],
          present: (value) => (s) => initializerString(b, instr, value, s),
        },
        flagText,
        CARRIER,
      ),
      ...realmRegExp(b, instr, held, flagText)(r),
    ];
  };

/** RegExp(pattern, flags) over its argument values; `returnsPattern` as §22.2.4.1 step 2.b of a call. */
function regExpOf(b: ObjectStaticBuilders, instr: IrInstr, args: readonly IrValueId[], returnsPattern: boolean): Arm {
  const [pattern, flags] = args;
  const construct = initializeRegExp(b, instr, pattern, flags);
  if (pattern === undefined || !b.kinds.kindsOf(pattern).some((kind) => IS_OBJECT[kind])) return construct;
  const get = (name: string, value: IrValueId) => {
    const property = getNamed(b, pattern, name, value);
    return [...property.instrs, property.get];
  };
  // Branded objects provide internal slots even if public source and flags are shadowed.
  const copy = copyRegExp(b, instr, pattern, flags);
  // An ordinary object inheriting @@match uses observable Get(source), Get(flags),
  // before either conversion. Explicit flags suppress the second property access.
  const fromProperties: Arm = (r) => {
    const [source, options] = [b.fresh(), b.fresh()];
    return [
      ...get("source", source),
      ...unlessUndefined(
        b,
        instr,
        flags,
        {
          absent: (s) => get("flags", s),
          present: (held) => (s) => [carried(held, s)],
        },
        options,
        CARRIER,
      ),
      ...initializeRegExp(b, instr, source, options)(r),
    ];
  };
  const [branded, matches] = [b.fresh(), b.fresh()];
  const allocate: Arm = (r) => [b.branch(branded, copy, fromProperties, r, CARRIER)];
  const isOwnConstructor: Arm = (r) => {
    const [actual, intrinsic] = [b.fresh(), b.fresh()];
    return [
      ...get("constructor", actual),
      ...b.realmIntrinsic(REGEXP_ID, intrinsic),
      b.intrinsic(instr, "js.value.strict_eq", [actual, intrinsic], r),
    ];
  };
  const fromRegExp: Arm = (r) => {
    if (!returnsPattern) return allocate(r);
    const same = b.fresh();
    return [
      ...unlessUndefined(
        b,
        instr,
        flags,
        { absent: isOwnConstructor, present: () => (s) => [booleanConst(false, s)] },
        same,
        BOOLEAN,
      ),
      b.branch(same, (s) => [carried(pattern, s)], allocate, r, CARRIER),
    ];
  };
  // (#8410) A RegExp whose @@match a program made false is still copied by its slots.
  const unmatched: Arm = mayReplaceSymbolMethod(b.program.objects, "match")
    ? (r) => [b.branch(branded, copy, construct, r, CARRIER)]
    : construct;
  return (r) => [
    ...isRegExp(b, instr, pattern, branded, matches),
    b.branch(matches, fromRegExp, unmatched, r, CARRIER),
  ];
}
