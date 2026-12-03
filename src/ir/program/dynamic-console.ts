// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7709) The realm console's output methods (#6671), called as `console.m(…)`, detached or through the built-in caller
 * (`console.log.call(console, v)`): each argument as node's console prints a primitive, joined by spaces, one line on
 * the program's stdout; they answer `undefined`. Node prints an object or a function by inspection (`{ a: 1 }`), which
 * the realm does not model: such an argument is the run-time abort, never its ToString.
 */
import { IR_ASYNC_CONSOLE_LOG_STRING_FN } from "../core/async-callables.js";
import { irIntrinsicFuncRef } from "../core/callable-bindings.js";
import { IR_CLOSURE_ARGUMENT, IR_CLOSURE_ARGUMENT_COUNT } from "../core/closure-invocation-callables.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { closureCall } from "./dynamic-function-methods.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { TO_STRING_ARM, article } from "./dynamic-value-kinds.js";
import { BOOLEAN, CARRIER, F64, carried } from "./dynamic-value-types.js";
import { appendText, number, read, statement, when, write } from "./slot-instrs.js";

interface Text {
  readonly instrs: IrInstr[];
  readonly value: IrValueId;
}

export function consoleWrite(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr, args, argumentVector } = call;
  const text = argumentVector === undefined ? joined(b, instr, args) : joinedVector(b, instr, argumentVector);
  const [newline, line] = [b.fresh(), b.fresh()];
  return [
    ...text.instrs,
    b.text("\n", newline),
    b.concat(text.value, newline, line),
    { kind: "call", target: irIntrinsicFuncRef(IR_ASYNC_CONSOLE_LOG_STRING_FN), args: [line], ...statement },
    b.intrinsic(instr, "js.value.undefined", [], result),
  ];
}

/** The call's own arguments, joined by spaces. */
function joined(b: ObjectStaticBuilders, instr: IrInstr, args: readonly IrValueId[]): Text {
  if (args.length === 0) {
    const empty = b.fresh();
    return { instrs: [b.text("", empty)], value: empty };
  }
  const instrs: IrInstr[] = [];
  const texts = args.map((value) => {
    const text = b.fresh();
    instrs.push(...consoleText(b, instr, value, text));
    return text;
  });
  if (texts.length === 1) return { instrs, value: texts[0]! };
  const space = b.fresh();
  instrs.push(b.text(" ", space));
  const value = texts.reduce((left, right) => {
    const [separated, both] = [b.fresh(), b.fresh()];
    instrs.push(b.concat(left, space, separated), b.concat(separated, right, both));
    return both;
  });
  return { instrs, value };
}

/** The built-in caller's argument vector, every argument it holds, joined by spaces. */
function joinedVector(b: ObjectStaticBuilders, instr: IrInstr, vector: IrValueId): Text {
  const output = b.slot("console line", { kind: "externref" });
  const at = b.slot("console argument", { kind: "f64" });
  const [count, zero, one, space, empty, initial, current, more, index, nonfirst, argument, text, next, stored, value] =
    Array.from({ length: 15 }, b.fresh);
  return {
    value,
    instrs: [
      closureCall(IR_CLOSURE_ARGUMENT_COUNT, [vector], count, F64),
      number(0, zero),
      number(1, one),
      b.text(" ", space),
      b.text("", empty),
      carried(empty, initial),
      write(output, initial),
      write(at, zero),
      {
        kind: "while.loop",
        cond: [
          read(at, current),
          { kind: "binary", op: "f64.lt", lhs: current, rhs: count, result: more, resultType: BOOLEAN },
        ],
        condValue: more,
        body: [
          read(at, index),
          { kind: "binary", op: "f64.gt", lhs: index, rhs: zero, result: nonfirst, resultType: BOOLEAN },
          when(nonfirst, appendText(b, instr, output, space)),
          closureCall(IR_CLOSURE_ARGUMENT, [vector, index], argument),
          ...consoleText(b, instr, argument, text),
          ...appendText(b, instr, output, text),
          { kind: "binary", op: "f64.add", lhs: index, rhs: one, result: next, resultType: F64 },
          write(at, next),
        ],
        ...statement,
      },
      read(output, stored, CARRIER),
      b.intrinsic(instr, "js.value.as_string", [stored], value),
    ],
  };
}

/** How node's console prints the primitive `value` (ToString, but `-0` for negative zero); an object aborts. */
function consoleText(b: ObjectStaticBuilders, instr: IrInstr, value: IrValueId, result: IrValueId): IrInstr[] {
  return b.kindChain(
    instr,
    value,
    result,
    (kind, r) =>
      kind === "number"
        ? numberText(b, instr, value, r)
        : TO_STRING_ARM[kind] === "to-primitive"
          ? b.abortText(instr, `console output of ${article(kind)}: node prints it by inspection`, r)
          : b.stringOf(instr, value, r, [kind]),
    b.kinds.kindsOf(value),
  );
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
