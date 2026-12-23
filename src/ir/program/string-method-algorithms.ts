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
import { STRING_FROM_CHAR_CODE } from "../../shared/contracts/string-from-char-code.js";
import type { OrdinaryObjectRuntimeFeature } from "../runtime/contracts/manifest.js";
import { isUncoercible, type BuiltinCall } from "./builtin-method-algorithms.js";
import { stringConcat } from "./dynamic-string-concat.js";
import { createHtml } from "./dynamic-string-html.js";
import { repeat } from "./dynamic-string-repeat.js";
import { split } from "./dynamic-string-split.js";
import { receiverKinds } from "./dynamic-builtin-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { regexpMatchOrSearch, regexpReplace, unlessIsRegExp } from "./dynamic-regexp-test.js";
import { realmCall, typeErrorAnswer } from "./dynamic-realm-calls.js";
import type { Arm } from "./dynamic-value-chains.js";
import { callArguments } from "./dynamic-index-loop.js";
import type { LegalizationProgram } from "./dynamic-value-kinds.js";
import { CARRIER, carried } from "./dynamic-value-types.js";
import { PAST_THE_END, positions, type Positions } from "./string-positions.js";
import { argumentString } from "./string-operands.js";

export function holdsFromCharCode(program: LegalizationProgram): boolean {
  return program.objects.realmFamilies.has("wrapper") && program.objects.methodValues.has(STRING_FROM_CHAR_CODE);
}

/** Convert the arguments left to right into one preallocated UTF-16 array. Fixed calls use the scalar arguments. */
export function fromCharCode(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const [count, buffer] = [b.fresh(), b.fresh()];
  const input = callArguments(b, "fromCharCode index", call, count);
  return [
    input.count,
    realmCall("js.object.string-buffer", [count], buffer),
    ...input.each((argument, index) => {
      const numeric = b.fresh();
      return [
        ...b.toNumber(call.instr, argument, numeric),
        realmCall("js.object.string-buffer-put", [buffer, index, numeric]),
      ];
    }),
    carried(buffer, result),
  ];
}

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
  charCodeAt: { args: ["position"], native: "js.object.string-char-code-at", answer: "code-unit" },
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
  // §22.1.3.19 with a RegExp search value and a string replacement (`dynamic-regexp-test.ts`).
  replace: { algorithm: regexpReplace },
  // §22.1.3.23 (`dynamic-string-split.ts`).
  split: { algorithm: split },
  // §22.1.3.5 (`dynamic-string-concat.ts`).
  concat: { algorithm: stringConcat },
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
  repeat: { algorithm: repeat },
  // (#8588) §B.2.2.2–§B.2.2.14: CreateHTML of each method's tag (`dynamic-string-html.ts`).
  ...(Object.fromEntries(
    STRING_HTML_METHOD_NAMES.map((name): [StringHtmlMethod, AlgorithmStringMethod] => [
      name,
      { algorithm: (b, call, result) => createHtml(b, call, name, result) },
    ]),
  ) as Record<StringHtmlMethod, AlgorithmStringMethod>),
};

/** The String.prototype method `name` over `call`, into the carrier `result`. */
export function stringMethod(
  b: ObjectStaticBuilders,
  call: BuiltinCall,
  name: NativeStringPrototypeAlgorithm,
  result: IrValueId,
): IrInstr[] {
  const method = METHODS[name];
  const run = (r: IrValueId): IrInstr[] =>
    "algorithm" in method ? method.algorithm(b, call, r) : nativeRow(b, call, name, method, r);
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
): IrInstr[] {
  const [text, ref] = [b.fresh(), b.fresh()];
  const receiver: IrInstr[] = [...b.stringOf(call.instr, call.receiver, text), carried(text, ref)];
  if (method.defaultLocaleOnly && call.args[0] !== undefined) {
    const absent = b.holds(call.instr, call.args[0], ["undefined"]);
    return [
      ...receiver,
      ...absent.instrs,
      b.branch(
        absent.cond,
        (answer) => [realmCall(method.native, [ref], answer)],
        (answer) => b.abort(call.instr, "explicit locales require locale-specific String case mapping", answer),
        r,
        CARRIER,
      ),
    ];
  }
  const row: Arm = (result) => {
    const body: IrInstr[] = [];
    const p = positions(b.fresh, body);
    const args = method.args.map((kind, index) => argument(b, p, body, call.instr, kind, call.args[index]));
    // Only a row that combines positions reads the length; the other rows' callables bound the positions themselves.
    const operands = method.operands?.(p, args, p.length(text)) ?? args;
    const answer = method.answer === "string" ? result : b.fresh();
    body.push(realmCall(method.native, [ref, ...operands], answer));
    if (method.answer === "string") return body;
    const [intrinsic, value] = unboxed(p, method.answer, answer);
    return [...body, b.intrinsic(call.instr, intrinsic, [value], result)];
  };
  const converted = method.rejectsRegExp
    ? unlessIsRegExp(b, call.instr, `String.prototype.${name}`, call.args[0], row)
    : row;
  return [...receiver, ...converted(r)];
}

/** The box intrinsic, and its operand made in `p`'s buffer, of the callable's non-string `answer`. */
function unboxed(
  p: Positions,
  kind: Exclude<NativeStringMethod["answer"], "string">,
  answer: IrValueId,
): readonly ["js.boolean.box" | "js.number.box", IrValueId] {
  if (kind === "boolean") return ["js.boolean.box", answer];
  if (kind === "found") return ["js.boolean.box", p.below(p.constant(-1), answer)];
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
