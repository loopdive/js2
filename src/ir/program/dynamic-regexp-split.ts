// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * RegExp.prototype[@@split] (§22.2.6.14) as the realm's function: the realm's private sticky matcher where nothing the
 * program wrote can be observed ({@link privateMatcher}), else (#8431) the specification's steps over a copy of the
 * RegExp by its species ({@link splitBySpecies}).
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { REGEXP_ID } from "../../runtime/contracts/native-realm-catalog.js";
import { appendAt, emptyArray, lengthOfArrayLike } from "./dynamic-array-like.js";
import { getIndex } from "./dynamic-index-operations.js";
import { INDEX, POSITION, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { lengthNumber, uint32 } from "./dynamic-number-steps.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { speciesConstructor } from "./dynamic-promise-capability.js";
import { getNamed, namedKey, realmCall } from "./dynamic-realm-calls.js";
import {
  NO_EXEC_RESULT,
  methodAbort,
  onObjectReceiver,
  regexpExecution,
  shadowedProtocol,
  unlessSubclassMade,
} from "./dynamic-regexp-test.js";
import { splitLimit } from "./dynamic-string-split.js";
import { type Arm, I32, holdsObject } from "./dynamic-value-chains.js";
import { holdsRegExpExec } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, booleanConst, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { flagsString, fullUnicode, setLastIndex } from "./regexp-global-match.js";
import { overSpeciesCopy } from "./regexp-species.js";
import { codePointWidth, holdsLiteral } from "./string-operands.js";
import { positions } from "./string-positions.js";

const METHOD = "RegExp.prototype[Symbol.split]";

export const regexpSymbolSplit = onObjectReceiver(METHOD, (b, { instr, receiver, args: [, limit] }, subject) => (r) => {
  const [species, unobserved] = [b.fresh(), b.fresh()];
  const native: Arm = (s) => {
    const count = b.fresh();
    return [...splitLimit(b, instr, limit, count), realmCall("js.object.regexp-split", [subject, receiver, count], s)];
  };
  const observed = holdsRegExpExec(b.program.objects)
    ? splitBySpecies(b, instr, receiver, subject, species, limit)
    : methodAbort(b, instr, METHOD)(NO_EXEC_RESULT);
  return [
    ...speciesConstructor(b, instr, receiver, species, REGEXP_ID),
    ...privateMatcher(b, instr, receiver, species, limit, unobserved),
    b.branch(unobserved, native, observed, r, CARRIER),
  ];
});

/**
 * Whether the realm's matcher answers as steps 5-20 do: `species` is %RegExp%, `regexp` a realm RegExp whose protocol
 * is the realm's, and `limit`, converted once the flags are read, is no object, so its conversion changes neither.
 */
function privateMatcher(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  regexp: IrValueId,
  species: IrValueId,
  limit: IrValueId | undefined,
  result: IrValueId,
): IrInstr[] {
  const no: Arm = (r) => [booleanConst(false, r)];
  const [intrinsic, same] = [b.fresh(), b.fresh()];
  const inert: Arm = (r) => {
    if (limit === undefined) return [booleanConst(true, r)];
    const object = holdsObject(b, instr, limit);
    return [...object.instrs, { kind: "unary", op: "i32.eqz", rand: object.cond, result: r, resultType: BOOLEAN }];
  };
  const unshadowed: Arm = (r) => {
    const [flags, shadowed] = [b.fresh(), b.fresh()];
    return [...shadowedProtocol(b, regexp, flags, shadowed), b.branch(shadowed, no, inert, r, BOOLEAN)];
  };
  const branded: Arm = (r) => {
    const brand = b.fresh();
    const plain = unlessSubclassMade(b, instr, regexp, no, unshadowed, BOOLEAN);
    return [realmCall("js.object.is-regexp", [regexp], brand), b.branch(brand, plain, no, r, BOOLEAN)];
  };
  return [
    ...b.realmIntrinsic(REGEXP_ID, intrinsic),
    b.intrinsic(instr, "js.value.strict_eq", [species, intrinsic], same),
    b.branch(same, branded, no, result, BOOLEAN),
  ];
}

/** Steps 5-20 past the species constructor `species`: a sticky copy of `regexp`, tried along `subject`. */
const splitBySpecies =
  (
    b: ObjectStaticBuilders,
    instr: IrInstr,
    regexp: IrValueId,
    subject: IrValueId,
    species: IrValueId,
    limit: IrValueId | undefined,
  ): Arm =>
  (result) => {
    const [flags, stickyFlags] = [b.fresh(), b.fresh()];
    const body = flagsString(b, instr, regexp, flags);
    const unicode = fullUnicode(b, body, flags);
    const sticky = holdsLiteral(b, body, flags, "y");
    const withSticky: Arm = (r) => {
      const [text, y, joined] = Array.from({ length: 3 }, b.fresh);
      return [
        b.intrinsic(instr, "js.value.as_string", [flags], text),
        b.text("y", y),
        b.concat(text, y, joined),
        carried(joined, r),
      ];
    };
    const collect =
      (splitter: IrValueId): Arm =>
      (array) => {
        const count = b.slot("split count", INDEX);
        const [converted, max] = [b.fresh(), b.fresh()];
        const parts: Parts = { array, count, max };
        return [
          ...emptyArray(b, array, count),
          ...splitLimit(b, instr, limit, converted),
          ...uint32(b, converted, max),
          ...whileWanted(b, parts, splitParts(b, instr, splitter, subject, unicode, parts)),
        ];
      };
    return [
      ...body,
      b.branch(sticky, (r) => [carried(flags, r)], withSticky, stickyFlags, CARRIER),
      ...overSpeciesCopy(b, instr, METHOD, species, [regexp, stickyFlags], collect)(result),
    ];
  };

/** The answer: its Array, the slot of how many elements it has, and the limit of them, a Number. */
interface Parts {
  readonly array: IrValueId;
  readonly count: number;
  readonly max: IrValueId;
}

/** Whether the answer is below its limit, into `result`. */
function wanted(b: ObjectStaticBuilders, { count, max }: Parts, result: IrValueId): IrInstr[] {
  const collected = b.fresh();
  return [
    readSlot(count, collected),
    { kind: "binary", op: "f64.lt", lhs: collected, rhs: max, result, resultType: BOOLEAN },
  ];
}

/** `then` while the answer is below its limit: what the specification's return at the limit skips. */
function whileWanted(b: ObjectStaticBuilders, parts: Parts, then: IrInstr[]): IrInstr[] {
  const below = b.fresh();
  return [...wanted(b, parts, below), statementIf(below, then)];
}

/** Steps 15-20: an empty `subject` is the one part unless `splitter` matches it, any other is split at every match. */
function splitParts(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  splitter: IrValueId,
  subject: IrValueId,
  unicode: IrValueId,
  parts: Parts,
): IrInstr[] {
  const [text, match, missed, empty] = Array.from({ length: 4 }, b.fresh);
  const body: IrInstr[] = [b.intrinsic(instr, "js.value.as_string", [subject], text)];
  const p = positions(b.fresh, body);
  const size = p.length(text);
  body.push({ kind: "unary", op: "i32.eqz", rand: size, result: empty, resultType: BOOLEAN });
  return [
    ...body,
    statementIf(
      empty,
      [
        ...regexpExecution(b, instr, splitter, subject)(match),
        ...b.anyKind(instr, ["null"], match, missed),
        statementIf(missed, appendAt(b, parts.count, parts.array, subject)),
      ],
      splitAtMatches(b, instr, splitter, { subject, size, unicode }, parts),
    ),
  ];
}

/** The string carrier split, its i32 length, and whether a position advances by code point. */
interface Source {
  readonly subject: IrValueId;
  readonly size: IrValueId;
  readonly unicode: IrValueId;
}

/**
 * Steps 16-20: the slots hold the end of the last match and the position tried next, i32 positions in the string. A
 * match that ends where the last one did is none.
 */
function splitAtMatches(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  splitter: IrValueId,
  source: Source,
  parts: Parts,
): IrInstr[] {
  const { subject, size, unicode } = source;
  const [reached, tried] = [b.slot("split last end", POSITION), b.slot("split position", POSITION)];
  const [at, below, proceed, match, missed, last, rest] = Array.from({ length: 7 }, b.fresh);
  const start: IrInstr[] = [];
  const zero = positions(b.fresh, start).constant(0);
  const advance = (): IrInstr[] => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const width = p.select(unicode, codePointWidth(b, body, subject, at), p.constant(1));
    const next = p.add(at, width);
    return [...body, writeSlot(tried, next)];
  };
  const condition: IrInstr[] = [readSlot(tried, at, I32)];
  const inside = positions(b.fresh, condition).below(at, size);
  condition.push(...wanted(b, parts, below));
  condition.push({ kind: "binary", op: "i32.and", lhs: inside, rhs: below, result: proceed, resultType: BOOLEAN });
  return [
    ...start,
    writeSlot(reached, zero),
    writeSlot(tried, zero),
    {
      kind: "while.loop",
      cond: condition,
      condValue: proceed,
      body: [
        ...tryAt(b, instr, splitter, subject, at, match),
        ...b.anyKind(instr, ["null"], match, missed),
        statementIf(
          missed,
          advance(),
          takeSeparator(b, instr, splitter, source, { match, at, reached, tried }, parts, advance),
        ),
      ],
      result: null,
      resultType: null,
    },
    ...whileWanted(b, parts, [
      readSlot(reached, last, I32),
      realmCall("js.object.string-substring", [subject, last, size], rest),
      ...appendAt(b, parts.count, parts.array, rest),
    ]),
  ];
}

/** Steps 19.a-b: RegExpExec of `splitter` with its lastIndex at the i32 `at`. */
function tryAt(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  splitter: IrValueId,
  subject: IrValueId,
  at: IrValueId,
  match: IrValueId,
): IrInstr[] {
  const body: IrInstr[] = [];
  const number = positions(b.fresh, body).asNumber(at);
  const boxed = b.fresh();
  const last = namedKey(b, "lastIndex");
  return [
    ...body,
    b.intrinsic(instr, "js.number.box", [number], boxed),
    ...last.instrs,
    ...setLastIndex(b, splitter, last.key, boxed),
    ...regexpExecution(b, instr, splitter, subject)(match),
  ];
}

interface Separator {
  readonly match: IrValueId;
  /** The i32 position the match starts at. */
  readonly at: IrValueId;
  /** The slots of {@link splitAtMatches}. */
  readonly reached: number;
  readonly tried: number;
}

/** Step 19.d: the part before `match` and its captures, or `advance` where the match ends at the last one's end. */
function takeSeparator(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  splitter: IrValueId,
  { subject, size }: Source,
  { match, at, reached, tried }: Separator,
  parts: Parts,
  advance: () => IrInstr[],
): IrInstr[] {
  const [lastIndex, length, previous, stuck, part] = Array.from({ length: 5 }, b.fresh);
  const read = getNamed(b, splitter, "lastIndex", lastIndex);
  const body = [...read.instrs, read.get, ...lengthNumber(b, instr, lastIndex, length)];
  const p = positions(b.fresh, body);
  const end = p.min(p.integer(length), size);
  body.push(readSlot(reached, previous, I32));
  body.push({ kind: "binary", op: "i32.eq", lhs: end, rhs: previous, result: stuck, resultType: BOOLEAN });
  return [
    ...body,
    statementIf(stuck, advance(), [
      realmCall("js.object.string-substring", [subject, previous, at], part),
      ...appendAt(b, parts.count, parts.array, part),
      ...whileWanted(b, parts, [
        writeSlot(reached, end),
        writeSlot(tried, end),
        ...appendCaptures(b, instr, match, parts),
      ]),
    ]),
  ];
}

/** Steps 19.d.iv.6-9: the captures of `match`, the elements from 1 on, up to the limit. */
function appendCaptures(b: ObjectStaticBuilders, instr: IrInstr, match: IrValueId, parts: Parts): IrInstr[] {
  const [size, collected, room, one, bound, end] = Array.from({ length: 6 }, b.fresh);
  const capture = (index: IrValueId): IrInstr[] => {
    const value = b.fresh();
    return [...getIndex(b, match, index, value), ...appendAt(b, parts.count, parts.array, value)];
  };
  return [
    ...lengthOfArrayLike(b, instr, match, size).instrs,
    readSlot(parts.count, collected),
    numberConst(1, one),
    { kind: "binary", op: "f64.sub", lhs: parts.max, rhs: collected, result: room, resultType: F64 },
    { kind: "binary", op: "f64.add", lhs: room, rhs: one, result: bound, resultType: F64 },
    b.intrinsic(instr, "math.min", [size, bound], end),
    ...indexLoop(b, "split capture index", one, end, capture),
  ];
}
