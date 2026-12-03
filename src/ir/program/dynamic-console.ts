// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7709) The realm console's output methods (#6671), called as `console.m(…)`, detached or through the built-in caller
 * (`console.log.call(console, v)`): each argument as node's console prints a primitive, joined by spaces, one line on
 * the program's stdout; they answer `undefined`. What node prints otherwise is the run-time abort, never a ToString:
 * an object or a function (node inspects it, `{ a: 1 }`), and a first string argument with a `%` followed by more
 * arguments (node formats it, `util.format`).
 */
import { IR_ASYNC_CONSOLE_LOG_STRING_FN } from "../core/async-callables.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import { IR_CLOSURE_ARGUMENT_COUNT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { closureCall } from "./dynamic-function-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { realmCall } from "./dynamic-realm-calls.js";
import { I32 } from "./dynamic-value-chains.js";
import { TO_STRING_ARM, article } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, carried } from "./dynamic-value-types.js";
import { appendText, forEachArgument, number, read, statement, when, write } from "./slot-instrs.js";

const FORMAT = "console output of a format string: node formats it with util.format";

/**
 * Whether an argument is the first of several, so a string with a `%` is a format: a constant for the call's own
 * arguments, else the value that holds it.
 */
type Formats = boolean | IrValueId;

export function consoleWrite(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, args, argumentVector } = call;
  const output = b.slot("console line", { kind: "externref" });
  const [empty, initial, space, newline, line, stored, text] = Array.from({ length: 7 }, b.fresh);
  // One argument's text, appended to the line.
  const append = (value: IrValueId, formats: Formats): IrInstr[] => {
    const rendered = b.fresh();
    return [...consoleText(b, instr, value, rendered, formats), ...appendText(b, instr, output, rendered)];
  };
  const separate = () => appendText(b, instr, output, space);
  const appended =
    argumentVector === undefined
      ? args.flatMap((value, index) => [
          ...(index > 0 ? separate() : []),
          ...append(value, index === 0 && args.length > 1),
        ])
      : vectorArguments(b, argumentVector, append, separate);
  return [
    b.text("", empty),
    carried(empty, initial),
    write(output, initial),
    ...(argumentVector === undefined && args.length < 2 ? [] : [b.text(" ", space)]),
    ...appended,
    read(output, stored, CARRIER),
    b.intrinsic(instr, "js.value.as_string", [stored], text),
    b.text("\n", newline),
    b.concat(text, newline, line),
    { kind: "call", target: irIntrinsicFuncRef(IR_ASYNC_CONSOLE_LOG_STRING_FN), args: [line], ...statement },
    b.intrinsic(instr, "js.value.undefined", [], result),
  ];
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
    closureCall(IR_CLOSURE_ARGUMENT_COUNT, [vector], count, F64),
    number(0, zero),
    number(1, one),
    { kind: "binary", op: "f64.gt", lhs: count, rhs: one, result: many, resultType: BOOLEAN },
    ...forEachArgument(b, vector, count, b.slot("console argument", { kind: "f64" }), (argument, index) => {
      const [first, later, formats] = Array.from({ length: 3 }, b.fresh);
      return [
        { kind: "binary", op: "f64.eq", lhs: index, rhs: zero, result: first, resultType: BOOLEAN },
        { kind: "binary", op: "f64.gt", lhs: index, rhs: zero, result: later, resultType: BOOLEAN },
        when(later, separate()),
        { kind: "binary", op: "i32.and", lhs: first, rhs: many, result: formats, resultType: BOOLEAN },
        ...append(argument, formats),
      ];
    }),
  ];
}

/** How node's console prints `value` (ToString of a primitive, but `-0`); anything else aborts (the module doc). */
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
        : kind === "string" && formats !== false
          ? unlessFormat(b, instr, value, r, formats)
          : TO_STRING_ARM[kind] === "to-primitive"
            ? b.abortText(instr, `console output of ${article(kind)}: node prints it by inspection`, r)
            : b.stringOf(instr, value, r, [kind]),
    b.kinds.kindsOf(value),
  );
}

/** The string `value`, unless it has a `%` and `formats`. */
function unlessFormat(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
  formats: true | IrValueId,
): IrInstr[] {
  const [text, textRef, percent, percentRef, start, found, hasPercent, format] = Array.from({ length: 8 }, b.fresh);
  const and: IrInstr[] =
    formats === true
      ? []
      : [{ kind: "binary", op: "i32.and", lhs: hasPercent, rhs: formats, result: format, resultType: BOOLEAN }];
  return [
    b.intrinsic(instr, "js.value.as_string", [value], text),
    carried(text, textRef),
    b.text("%", percent),
    carried(percent, percentRef),
    { kind: "const", value: { kind: "i32", value: 0 }, result: start, resultType: I32 },
    realmCall("js.object.string-index-of", [textRef, percentRef, start], found),
    { kind: "binary", op: "i32.ge_s", lhs: found, rhs: start, result: hasPercent, resultType: BOOLEAN },
    ...and,
    b.branch(
      formats === true ? hasPercent : format,
      (r) => b.abortText(instr, FORMAT, r),
      (r) => [b.intrinsic(instr, "js.value.as_string", [value], r)],
      result,
    ),
  ];
}

function numberText(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  const [unboxed, zero, isZero, one, sign, negative] = Array.from({ length: 6 }, b.fresh);
  return [
    b.intrinsic(instr, "js.number.unbox", [value], unboxed),
    number(0, zero),
    { kind: "binary", op: "f64.eq", lhs: unboxed, rhs: zero, result: isZero, resultType: BOOLEAN },
    b.branch(
      isZero,
      (r) => [
        number(1, one),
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
