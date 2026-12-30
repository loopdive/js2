// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7709) The realm console's output methods (#6671), called as `console.m(…)`, detached or through the built-in caller
 * (`console.log.call(console, v)`): each argument as node's console prints a primitive, joined by spaces, one line on
 * the program's stdout; they answer `undefined`. What node prints otherwise is the run-time abort, never a ToString:
 * an object or a function (node inspects it, `{ a: 1 }`), and a first string argument holding a `util.format`
 * directive (`%s`, `%%`, …) followed by more arguments (node formats it). (#7172) A program with such an abort site is
 * compiled again with the console library, whose methods hand these one finished string.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { Algorithm, BuiltinCall } from "./builtin-method-algorithms.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { constantArgumentOf } from "./dynamic-member-access.js";
import { argumentCount, realmCall } from "./dynamic-realm-calls.js";
import { I32 } from "./dynamic-value-chains.js";
import { TO_STRING_ARM, article } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, carried, numberConst, statementIf } from "./dynamic-value-types.js";
import { forEachArgument, readSlot } from "./dynamic-index-loop.js";
import { appendText, emptyText } from "./slot-instrs.js";
import { CONSOLE_METHODS, FORMAT_DIRECTIVES, holdsFormatDirective } from "../../shared/contracts/console-output.js";
import { STREAM, type Stream } from "../../shared/contracts/host-io.js";
import { printLine } from "./dynamic-console-line.js";

/** Every abort of this module starts so: a program that holds one gets the console library (`console-library.ts`). */
export const CONSOLE_ABORT_PREFIX = "console output of ";
const FORMAT = `${CONSOLE_ABORT_PREFIX}a format string: node formats it with util.format`;

/**
 * Whether an argument is the first of several, so a string with a directive is a format: a constant for the call's own
 * arguments, else the value that holds it.
 */
type Formats = boolean | IrValueId;

/** The streams of node's console: `warn` and `error` write to the second one. */
const ERROR_METHODS: ReadonlySet<string> = new Set(["warn", "error"] satisfies (typeof CONSOLE_METHODS)[number][]);

/** A direct call proven by the whole program keeps the same formatting and stream as a call through the object. */
export const consoleHelper = (name: (typeof CONSOLE_METHODS)[number]): string => `__ir_console_write:${name}`;
const DIRECT_METHODS = new Map(CONSOLE_METHODS.map((name) => [consoleHelper(name), name]));

export function directConsoleCall(b: ObjectStaticBuilders, instr: BuiltinCall["instr"], symbol: string) {
  const name = DIRECT_METHODS.get(symbol);
  return name && consoleWrite(b, streamOf(name), { instr, args: instr.args }, instr.result!);
}

const streamOf = (name: string) => (ERROR_METHODS.has(name) ? STREAM.error : STREAM.output);

/** The console's method `name`. */
export const consoleMethod =
  (name: (typeof CONSOLE_METHODS)[number]): Algorithm =>
  (b, call, result) =>
    consoleWrite(b, streamOf(name), call, result);

function consoleWrite(
  b: ObjectStaticBuilders,
  stream: Stream,
  call: Pick<BuiltinCall, "instr" | "args" | "argumentVector">,
  result: IrValueId,
): IrInstr[] {
  const { instr, args, argumentVector } = call;
  // A fixed single argument needs no separator, format scan, or accumulator.
  if (argumentVector === undefined && args.length === 1) {
    const [text, newline, line] = Array.from({ length: 3 }, b.fresh);
    return [
      ...consoleText(b, instr, args[0]!, text, false),
      b.text("\n", newline),
      b.concat(text, newline, line),
      ...printLine(b, stream, line),
      b.intrinsic(instr, "js.value.undefined", [], result),
    ];
  }
  const output = b.slot("console line", { kind: "externref" });
  const [newline, line, stored, text] = Array.from({ length: 4 }, b.fresh);
  const append = (value: IrValueId, formats: Formats): IrInstr[] => {
    const rendered = b.fresh();
    return [...consoleText(b, instr, value, rendered, formats), ...appendText(b, instr, output, rendered)];
  };
  const separate = (): IrInstr[] => {
    const space = b.fresh();
    return [b.text(" ", space), ...appendText(b, instr, output, space)];
  };
  const appended =
    argumentVector === undefined
      ? args.flatMap((value, index) => [
          ...(index > 0 ? separate() : []),
          ...append(value, index === 0 && formatsFirst(b, args)),
        ])
      : vectorArguments(b, argumentVector, append, separate);
  return [
    ...emptyText(b, output),
    ...appended,
    readSlot(output, stored, CARRIER),
    b.intrinsic(instr, "js.value.as_string", [stored], text),
    b.text("\n", newline),
    b.concat(text, newline, line),
    ...printLine(b, stream, line),
    b.intrinsic(instr, "js.value.undefined", [], result),
  ];
}

/**
 * Whether the call's first argument may be a format: there are more, and it is no constant string without a directive
 * (`console.log("label:", x)` searches nothing).
 */
function formatsFirst(b: ObjectStaticBuilders, args: readonly IrValueId[]): boolean {
  if (args.length < 2) return false;
  const text = constantArgumentOf(b.definitions, args[0]!);
  return text === undefined || holdsFormatDirective(text);
}

/** Every argument the built-in caller's `vector` holds, through `append`, `separate` before all but the first. */
function vectorArguments(
  b: ObjectStaticBuilders,
  vector: IrValueId,
  append: (value: IrValueId, formats: Formats) => IrInstr[],
  separate: () => IrInstr[],
): IrInstr[] {
  const [count, zero, one, many] = Array.from({ length: 4 }, b.fresh);
  return [
    argumentCount(vector, count),
    numberConst(0, zero),
    numberConst(1, one),
    { kind: "binary", op: "f64.gt", lhs: count, rhs: one, result: many, resultType: BOOLEAN },
    ...forEachArgument(b, "console argument", vector, zero, count, (argument, index) => {
      const [first, formats] = [b.fresh(), b.fresh()];
      return [
        { kind: "binary", op: "f64.eq", lhs: index, rhs: zero, result: first, resultType: BOOLEAN },
        statementIf(first, [], separate()),
        { kind: "binary", op: "i32.and", lhs: first, rhs: many, result: formats, resultType: BOOLEAN },
        ...append(argument, formats),
      ];
    }),
  ];
}

/** How node's console prints `value` (ToString, but `-0` and `1n`); anything else aborts (the module doc). */
function consoleText(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
  formats: Formats,
): IrInstr[] {
  return b.kindChain(
    instr,
    value,
    result,
    (kind, r) =>
      kind === "number"
        ? numberText(b, instr, value, r)
        : kind === "bigint"
          ? bigintText(b, instr, value, r)
          : kind === "string" && formats !== false
            ? unlessFormat(b, instr, value, r, formats)
            : TO_STRING_ARM[kind] === "to-primitive"
              ? b.abortText(instr, `${CONSOLE_ABORT_PREFIX}${article(kind)}: node prints it by inspection`, r)
              : b.stringOf(instr, value, r, [kind]),
    b.kinds.kindsOf(value),
  );
}

/**
 * The string `value`, unless `formats` and it holds a directive. `formats` is tested first, so only the first of several
 * arguments searches for the directives.
 */
function unlessFormat(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
  formats: true | IrValueId,
): IrInstr[] {
  const plain = (r: IrValueId): IrInstr[] => [b.intrinsic(instr, "js.value.as_string", [value], r)];
  const formatted = (r: IrValueId): IrInstr[] => {
    const start = b.fresh();
    const directive = b.disjunction(
      FORMAT_DIRECTIVES.map((needle) => (holds) => {
        const [text, textRef, found] = Array.from({ length: 3 }, b.fresh);
        return [
          b.text(needle, text),
          carried(text, textRef),
          realmCall("js.object.string-index-of", [value, textRef, start], found),
          { kind: "binary", op: "i32.ge_s", lhs: found, rhs: start, result: holds, resultType: BOOLEAN },
        ];
      }),
    );
    return [
      { kind: "const", value: { kind: "i32", value: 0 }, result: start, resultType: I32 },
      ...directive.instrs,
      b.branch(directive.cond, (s) => b.abortText(instr, FORMAT, s), plain, r),
    ];
  };
  return formats === true ? formatted(result) : [b.branch(formats, formatted, plain, result)];
}

/** A BigInt prints with its suffix, `1n`. */
function bigintText(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const [digits, suffix] = [b.fresh(), b.fresh()];
  return [...b.stringOf(instr, value, digits, ["bigint"]), b.text("n", suffix), b.concat(digits, suffix, result)];
}

function numberText(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const [unboxed, zero, isZero, one, sign, negative] = Array.from({ length: 6 }, b.fresh);
  return [
    b.intrinsic(instr, "js.number.unbox", [value], unboxed),
    numberConst(0, zero),
    { kind: "binary", op: "f64.eq", lhs: unboxed, rhs: zero, result: isZero, resultType: BOOLEAN },
    b.branch(
      isZero,
      (r) => [
        numberConst(1, one),
        { kind: "binary", op: "f64.copysign", lhs: one, rhs: unboxed, result: sign, resultType: F64 },
        { kind: "binary", op: "f64.lt", lhs: sign, rhs: zero, result: negative, resultType: BOOLEAN },
        b.branch(
          negative,
          (s) => [b.text("-0", s)],
          (s) => [b.text("0", s)],
          r,
        ),
      ],
      (r) => b.stringOf(instr, value, r, ["number"]),
      result,
    ),
  ];
}
