// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7661, #7693) The String.prototype methods a call answers by the callee's identity (`dynamic-prototype-methods.ts`),
 * one row each behind RequireObjectCoercible(this value) ({@link requireObjectCoercible}). A native row is one
 * algorithm: the receiver's ToString, the arguments' conversions left to right (each can call the program's code,
 * `stringOf` / `toNumber`), then one native realm callable on the string. The positions are integers
 * (`string-positions.ts`), so a row states only how they combine into the callable's operands. (#7700) An algorithm
 * row names its own lowering, which converts its receiver and arguments itself: `match`'s and `replace`'s RegExp
 * protocol, `split`'s, and `concat`'s variadic arguments.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import {
  STRING_HTML_METHOD_NAMES,
  type NativeStringPrototypeAlgorithm,
  type StringHtmlMethod,
} from "../../runtime/contracts/native-realm-catalog.js";
import type { OrdinaryObjectRuntimeFeature } from "../runtime/contracts/manifest.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { codePointAt, stringAt } from "./dynamic-string-code-point.js";
import { stringConcat } from "./dynamic-string-concat.js";
import { createHtml } from "./dynamic-string-html.js";
import { localeCompare } from "./dynamic-string-locale-compare.js";
import { normalize } from "./dynamic-string-normalize.js";
import { pad } from "./dynamic-string-pad.js";
import { repeat } from "./dynamic-string-repeat.js";
import { replace, replaceAll } from "./dynamic-string-replace.js";
import { split } from "./dynamic-string-split.js";
import { isWellFormed, toWellFormed } from "./dynamic-string-well-formed.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { regexpMatchOrSearch } from "./dynamic-regexp-test.js";
import { stringMatchAll } from "./regexp-match-all.js";
import { mayBeRegExp, unlessIsRegExp } from "./is-regexp.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { isUncoercible, type CarrierKind } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import { PAST_THE_END, positions, type Positions } from "./string-positions.js";
import { argumentString, whereAbsent } from "./string-operands.js";

/** How a method converts an argument, and what it takes where the call passes none. */
type Argument =
  /** ToString; absent, "undefined". */
  | "string"
  /** ToIntegerOrInfinity; absent (and `undefined`, whose ToNumber is NaN), 0. */
  | "position"
  /**
   * A bound, substring's and slice's end or substr's count: ToIntegerOrInfinity; absent or `undefined`, +∞, which the
   * length then bounds.
   */
  | "bound"
  /** §22.1.3.11 steps 4–6: ToNumber, and a NaN (absent and `undefined` too) is +∞. */
  | "last";

interface NativeStringMethod {
  readonly args: readonly Argument[];
  readonly defaultLocaleOnly?: boolean;
  readonly native: OrdinaryObjectRuntimeFeature;
  /** The callable takes the native string itself, not its carrier. */
  readonly takesText?: true;
  /**
   * What the callable answers: a string, an index (an i32), a code unit (a Number, NaN past the end), a Boolean (an
   * i32), or an index whose answer is whether it was found (`found`, at least 0).
   */
  readonly answer: "string" | "index" | "code-unit" | "boolean" | "found";
  /** (#8056) IsRegExp(first argument) is the TypeError before any argument converts (§22.1.3.8 steps 3–4). */
  readonly rejectsRegExp?: true;
  /** The callable's operands after the string where they are not the converted arguments themselves. */
  readonly operands?: (p: Positions, args: readonly IrValueId[], length: IrValueId) => IrValueId[];
}

/** A method whose lowering is its own: it converts the receiver and the arguments in its algorithm's order. */
interface AlgorithmStringMethod {
  readonly answer?: "string";
  readonly algorithm: (b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId) => IrInstr[];
}

type StringMethod = NativeStringMethod | AlgorithmStringMethod;

const METHODS: Readonly<Record<NativeStringPrototypeAlgorithm, StringMethod>> = {
  toLowerCase: { args: [], native: "js.object.string-to-lower", answer: "string" },
  toUpperCase: { args: [], native: "js.object.string-to-upper", answer: "string" },
  toLocaleLowerCase: { defaultLocaleOnly: true, args: [], native: "js.object.string-to-lower", answer: "string" },
  toLocaleUpperCase: { defaultLocaleOnly: true, args: [], native: "js.object.string-to-upper", answer: "string" },
  trim: { args: [], native: "js.object.string-trim", answer: "string" },
  trimStart: { args: [], native: "js.object.string-trim-start", answer: "string" },
  trimEnd: { args: [], native: "js.object.string-trim-end", answer: "string" },
  indexOf: { args: ["string", "position"], native: "js.object.string-index-of", answer: "index" },
  lastIndexOf: { args: ["string", "last"], native: "js.object.string-last-index-of", answer: "index" },
  charCodeAt: { args: ["position"], native: "js.object.string-char-code-at", takesText: true, answer: "code-unit" },
  // §22.1.3.4 (`dynamic-string-code-point.ts`).
  codePointAt: { algorithm: codePointAt },
  // (#9144) §22.1.3.1.
  at: { algorithm: stringAt },
  // §22.1.3.25: the callable clamps both positions and orders them.
  substring: { args: ["position", "bound"], native: "js.object.string-substring", answer: "string" },
  // §22.1.3.2: empty where the position is no index.
  charAt: {
    args: ["position"],
    native: "js.object.string-substring",
    answer: "string",
    operands: (p, [at], length) => [at, p.unitEnd(at, length)],
  },
  // §22.1.3.22: empty where the end precedes the start.
  slice: {
    args: ["position", "bound"],
    native: "js.object.string-substring",
    answer: "string",
    operands: (p, [start, end], length) => {
      const from = p.relative(start, length);
      return [from, p.max(from, p.relative(end, length))];
    },
  },
  // §B.2.2.1: at most `count` units from the start, none for a negative count.
  substr: {
    args: ["position", "bound"],
    native: "js.object.string-substring",
    answer: "string",
    operands: (p, [start, count], length) => {
      const from = p.relative(start, length);
      return [from, p.add(from, p.min(p.max(count, p.constant(0)), p.sub(length, from)))];
    },
  },
  // §22.1.3.13 through the realm's default @@match (`dynamic-regexp-test.ts`).
  match: { algorithm: (b, call, result) => regexpMatchOrSearch(b, call, "match", result) },
  search: { algorithm: (b, call, result) => regexpMatchOrSearch(b, call, "search", result) },
  // §22.1.3.19 (`dynamic-string-replace.ts`).
  replace: { algorithm: replace },
  // §22.1.3.23 (`dynamic-string-split.ts`).
  split: { algorithm: split },
  // §22.1.3.5 (`dynamic-string-concat.ts`).
  concat: { algorithm: stringConcat, answer: "string" },
  // (#8056) §22.1.3.8: StringIndexOf from the clamped position finds the search string.
  includes: { rejectsRegExp: true, args: ["string", "position"], native: "js.object.string-index-of", answer: "found" },
  // (#8056) §22.1.3.24 / §22.1.3.7: the callable clamps the position and compares the code units there.
  startsWith: {
    rejectsRegExp: true,
    args: ["string", "position"],
    native: "js.object.string-starts-with",
    answer: "boolean",
  },
  endsWith: { rejectsRegExp: true, args: ["string", "bound"], native: "js.object.string-ends-with", answer: "boolean" },
  // §22.1.3.18 (`dynamic-string-repeat.ts`).
  repeat: { algorithm: repeat, answer: "string" },
  // (#9144) §22.1.3.10, §22.1.3.31 (`dynamic-string-well-formed.ts`).
  isWellFormed: { algorithm: isWellFormed },
  toWellFormed: { algorithm: toWellFormed, answer: "string" },
  // (#8411) §22.1.3.14 (`regexp-match-all.ts`).
  matchAll: { algorithm: stringMatchAll },
  // (#8429) §22.1.3.20 (`dynamic-string-replace.ts`).
  replaceAll: { algorithm: replaceAll },
  // §22.1.3.12 (`dynamic-string-locale-compare.ts`).
  localeCompare: { algorithm: localeCompare },
  // (#9135) `dynamic-string-pad.ts`.
  padStart: { algorithm: pad(true), answer: "string" },
  padEnd: { algorithm: pad(false), answer: "string" },
  // (#9164) `dynamic-string-normalize.ts`.
  normalize: { algorithm: normalize, answer: "string" },
  // (#8588) §B.2.2.2–§B.2.2.14: CreateHTML of each method's tag (`dynamic-string-html.ts`).
  ...(Object.fromEntries(
    STRING_HTML_METHOD_NAMES.map((name): [StringHtmlMethod, AlgorithmStringMethod] => [
      name,
      { algorithm: (b, call, result) => createHtml(b, call, name, result) },
    ]),
  ) as Record<StringHtmlMethod, AlgorithmStringMethod>),
};

const ANSWER_KIND = {
  string: "string",
  index: "number",
  "code-unit": "number",
  boolean: "boolean",
  found: "boolean",
} as const;
/** The names an array has a method of, too, which answers an array. */
const ARRAYS_ANSWER_OTHERWISE: ReadonlySet<NativeStringPrototypeAlgorithm> = new Set(["concat", "slice"]);
/**
 * (#8624) The one kind of value the realm's methods `name` answer for a receiver of one of the kinds `receiver`,
 * whatever the arguments are; `undefined`: they answer more than one.
 */
export function stringMethodAnswer(
  name: NativeStringPrototypeAlgorithm,
  receiver: readonly CarrierKind[],
): "string" | "number" | "boolean" | undefined {
  if (ARRAYS_ANSWER_OTHERWISE.has(name) && receiver.some((kind) => kind !== "string")) return undefined;
  const { answer } = METHODS[name];
  return answer && ANSWER_KIND[answer];
}

/** What a method's answer is handed on as: the carrier, or (#8624) the Boolean itself. */
type AnswerForm = "carrier" | "truth";
/** (#8624) Whether a call of the method `name` with `args` can hand on its Boolean itself. */
export const answersTruth = (
  b: ObjectStaticBuilders,
  name: NativeStringPrototypeAlgorithm,
  args: readonly IrValueId[],
): boolean => stringMethodAnswer(name, ["string"]) === "boolean" && !mayBeRegExp(b, args[0]);

/** The String.prototype method `name` over `call`, into `result`, a carrier but where `form` says otherwise. */
export function stringMethod(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: NativeStringPrototypeAlgorithm,
  result: IrValueId,
  form: AnswerForm = "carrier",
): IrInstr[] {
  const method = METHODS[name];
  const run = (r: IrValueId): IrInstr[] =>
    "algorithm" in method ? method.algorithm(b, call, r) : nativeRow(b, call, name, method, r, form);
  return requireObjectCoercible(b, call, `String.prototype.${name}`, run, result);
}

/**
 * RequireObjectCoercible(this value) of the String.prototype method `method`: the TypeError where the receiver may be
 * `null` or `undefined`, else `run`.
 */
export function requireObjectCoercible(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  method: string,
  run: Arm,
  result: IrValueId,
): IrInstr[] {
  const uncoercible = receiverKinds(b, call.receiver, call.detached).filter(isUncoercible);
  if (uncoercible.length === 0) return run(result);
  const refused = b.fresh();
  return [
    ...b.anyKind(call.instr, uncoercible, call.receiver, refused),
    b.branch(
      refused,
      (r) => typeErrorAnswer(b, call.instr, `${method} called on null or undefined`, r),
      run,
      result,
      CARRIER,
    ),
  ];
}

/** A native row: the receiver's ToString, the arguments' conversions, then the row's realm callable. */
function nativeRow(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: NativeStringPrototypeAlgorithm,
  method: NativeStringMethod,
  r: IrValueId,
  form: AnswerForm,
): IrInstr[] {
  const [text, ref] = [b.fresh(), b.fresh()];
  const receiver: IrInstr[] = [...b.stringOf(call.instr, call.receiver, text), carried(text, ref)];
  if (method.defaultLocaleOnly && call.args[0] !== undefined) {
    const mapped: Arm = (answer) => [realmCall(method.native, [ref], answer)];
    const reason = "explicit locales require locale-specific String case mapping";
    return [...receiver, ...whereAbsent(b, call.instr, call.args[0], mapped, reason)(r)];
  }
  const row: Arm = (result) => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const args = method.args.map((kind, index) => argument(b, p, body, call.instr, kind, call.args[index]));
    // Only a row that combines positions reads the length; the other rows' callables bound the positions themselves.
    const operands = method.operands?.(p, args, p.length(text)) ?? args;
    const isResult = method.answer === "string" || (method.answer === "boolean" && form === "truth");
    const answer = isResult ? result : b.fresh();
    body.push(realmCall(method.native, [method.takesText ? text : ref, ...operands], answer));
    if (isResult) return body;
    if (form === "truth") {
      isFound(p, answer, result);
      return body;
    }
    const [intrinsic, value] = unboxed(p, method.answer, answer);
    return [...body, b.intrinsic(call.instr, intrinsic, [value], result)];
  };
  const converted = method.rejectsRegExp
    ? unlessIsRegExp(b, call.instr, `String.prototype.${name}`, call.args[0], row)
    : row;
  return [...receiver, ...converted(r)];
}

/** Whether the index `answer` is one: `includes` of what `indexOf` answers. */
const isFound = (p: Positions, answer: IrValueId, into?: IrValueId): IrValueId => p.below(p.constant(-1), answer, into);

/** The box intrinsic, and its operand made in `p`'s buffer, of the callable's non-string `answer`. */
function unboxed(
  p: Positions,
  kind: Exclude<NativeStringMethod["answer"], "string">,
  answer: IrValueId,
): readonly ["js.boolean.box" | "js.number.box", IrValueId] {
  if (kind === "boolean") return ["js.boolean.box", answer];
  if (kind === "found") return ["js.boolean.box", isFound(p, answer)];
  return ["js.number.box", kind === "index" ? p.asNumber(answer) : answer];
}

/** The converted argument `value` (absent: `undefined`) of `kind`: its conversion appended to `body`, `p`'s buffer. */
function argument(
  b: ObjectStaticBuilders,
  p: Positions,
  body: IrInstr[],
  instr: IrInstr,
  kind: Argument,
  value: IrValueId | undefined,
): IrValueId {
  if (kind === "string") {
    const ref = b.fresh();
    body.push(...argumentString(b, instr, value, ref));
    return ref;
  }
  if (value === undefined) return p.constant(kind === "position" ? 0 : PAST_THE_END);
  const number = b.fresh();
  body.push(...b.toNumber(instr, value, number));
  const at = p.integer(number);
  if (kind === "position") return at;
  if (kind === "last") return p.select(p.isNaN(number), p.constant(PAST_THE_END), at);
  // ToNumber of `undefined` runs no code, so the conversion precedes the test.
  const absent = b.holds(instr, value, ["undefined"]);
  body.push(...absent.instrs);
  return p.select(absent.cond, p.constant(PAST_THE_END), at);
}
