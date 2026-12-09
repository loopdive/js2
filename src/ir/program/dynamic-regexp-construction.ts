// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7699) `new RegExp(p[, f])` and `RegExp(p[, f])` (§22.2.4.1) for a `p` that is no RegExp object: RegExpInitialize's
 * ToString of the pattern, then of the flags (`undefined` or absent is ""), and the realm's
 * `js.object.construct-regexp`, which parses the flags, compiles the pattern at run time (a SyntaxError for an invalid
 * one) and allocates the realm RegExp object. A call and a construct answer alike: a call returns `p` itself only when
 * `p` is a RegExp, which aborts here, as does every RegExp `p` (IsRegExp's copy of its source and flags). Each cause the
 * realm refuses is its own abort: a pattern the run-time compiler does not model (its `null`) and, where the program
 * holds `exec`, whose match builds no `indices`, a RegExp whose match may need them (its `undefined`).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall, unlessUndefined, type RealmConstruction } from "./dynamic-realm-calls.js";
import { hasDefaultRegExpMatch, isRealmRegExp } from "./dynamic-regexp-test.js";
import type { Arm } from "./dynamic-value-chains.js";
import { IS_OBJECT, holdsFamily } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, STRING, carried } from "./dynamic-value-types.js";

/** RegExpInitialize's ToString of `value` into the carrier `result`: "" where it is absent or `undefined`. */
function initializerString(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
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

/** Construct a RegExp from evaluated arguments: the pattern's and the flags' strings, then the realm's object. */
export function dynamicRegExpConstruction(
  b: ObjectStaticBuilders,
  instr: RealmConstruction,
  args: readonly IrValueId[],
): IrInstr[] {
  const [pattern, flags] = args;
  const made = b.fresh();
  const built: Arm = (r) => [carried(made, r)];
  // The realm returns its undefined sentinel for an unsupported indices result.
  const answered: Arm = holdsFamily(b.program, "regexp")
    ? (r) => {
        const unbuilt = b.fresh();
        const reason = "RegExp whose exec result needs indices (d flag)";
        return [
          ...b.anyKind(instr, ["undefined"], made, unbuilt),
          b.branch(unbuilt, (s) => b.abort(instr, reason, s), built, r, CARRIER),
        ];
      }
    : built;
  const construct: Arm = (r) => {
    const [source, flagText, outside] = [b.fresh(), b.fresh(), b.fresh()];
    return [
      ...initializerString(b, instr, pattern, source),
      ...initializerString(b, instr, flags, flagText),
      realmCall("js.object.construct-regexp", [source, flagText], made),
      { kind: "unary", op: "ref.is_null", rand: made, result: outside, resultType: BOOLEAN },
      b.branch(outside, (s) => b.abort(instr, "RegExp pattern outside the run-time compiler", s), answered, r, CARRIER),
    ];
  };
  if (pattern === undefined || !b.kinds.kindsOf(pattern).some((kind) => IS_OBJECT[kind]))
    return construct(instr.result!);
  const copies = b.fresh();
  // IsRegExp first consults @@match. The admitted realm can inherit the
  // original method through Object.create even when the pattern has no matcher slot.
  const unmodelled: Arm = (r) => b.abort(instr, "RegExp construction from a RegExp", r);
  if (b.program.objects.namesSymbol) {
    const object = b.fresh();
    return [
      ...b.anyKind(instr, ["object", "function"], pattern, object),
      b.branch(
        object,
        (r) => b.abort(instr, "RegExp construction with a possible Symbol.match override", r),
        construct,
        instr.result!,
        CARRIER,
      ),
    ];
  }
  const branded = b.fresh();
  return [
    ...hasDefaultRegExpMatch(b, instr, pattern, copies),
    b.branch(
      copies,
      unmodelled,
      (r) => [...isRealmRegExp(b, instr, pattern, branded), b.branch(branded, unmodelled, construct, r, CARRIER)],
      instr.result!,
      CARRIER,
    ),
  ];
}
