// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Translates a function: its parameters, its blocks and their ends. */
import type { IrFunctionBuilder } from "@loopdive/js2-core/ir/builder.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { IrGlobalRef } from "@loopdive/js2-core/ir/core/value-references.js";
import { STACK_ALIGNMENT } from "@loopdive/js2-core/frontend/addressed-module.js";
import { writeFlow } from "@loopdive/js2-core/frontend/flow.js";
import { I32, irTypeOf } from "@loopdive/js2-core/frontend/machine-code.js";
import { lowerAssignment } from "./assign.js";
import { lowerAssertion, lowerCall, lowerDropDyn } from "./calls.js";
import { type Frame, frameOf } from "./frame.js";
import { FunctionBody, integerOf, typeOfOperand } from "./function-body.js";
import { lowerIntrinsic } from "./intrinsics.js";
import {
  type BlockIndex,
  type Body,
  type End,
  isCall,
  isIntrinsic,
  type LocalIndex,
  type NumberKind,
  type Piece,
  type Place,
  placeBehind,
  type RustFunction,
  type RustType,
  type Statement,
  type TypeIndex,
} from "./mir.js";
import type { RustModule } from "./module.js";
import { carrierOf, Numbers } from "./numbers.js";
import { Places, type Value } from "./places.js";
import { isInMemory, returnsInMemory } from "./signature.js";
import { comparedWide } from "./wide.js";

const RESULT = 0;

export function lowerFunction(
  module: RustModule,
  definition: RustFunction,
  body: Body,
  builder: IrFunctionBuilder,
): void {
  const { types } = module;
  const numbers = new Numbers(builder);
  const result = types[body.locals[RESULT]!]!;
  const resultAddress = returnsInMemory(result) ? builder.addParam("result", I32) : undefined;
  const { whole, fields, callerLocation } = takeParameters(builder, body, types);
  builder.openBlock();

  const given = new Map<LocalIndex, IrValueId>();
  if (isInMemory(result)) given.set(RESULT, resultAddress!);
  for (const [local, [address]] of whole) if (isInMemory(types[body.locals[local]!]!)) given.set(local, address!);
  const frame = frameOf(
    body,
    types,
    (operand) => typeOfOperand(body, operand),
    (local) => given.has(local),
  );
  const { base, leaveFrame } = enterFrame(numbers, module.stackPointer, frame);
  const places = new Places(numbers, types, body.locals, frame, base, given);
  const fn = new FunctionBody(module, definition, body, numbers, places, frame, callerLocation);

  for (const [local, value] of whole) if (!given.has(local)) places.write(places.local(local), value);
  for (const [place, value] of fields) places.write(places.find(place), value);

  const leave = (): void => {
    const { pieces } = result;
    const value = pieces ? places.read(places.local(RESULT)) : [];
    const isReturned = resultAddress === undefined;
    if (!isReturned && pieces) places.write({ type: result, address: resultAddress, offset: 0 }, value);
    leaveFrame();
    builder.emitEarlyReturn((isReturned && value[0]) || null);
  };
  writeFlow(builder, {
    successors: (block) => waysFrom(body, body.blocks[block]!.end),
    write: (block, go) => {
      const { code, end } = body.blocks[block]!;
      for (const statement of code) lowerStatement(fn, statement);
      if (end === "return") leave();
      else if (end === "unreachable") fn.trap();
      else if ("goto" in end) go(end.goto);
      else lowerSwitch(fn, end, go);
    },
  });
  builder.terminate({ kind: "unreachable" });
}

/** What the function is passed: the locals that come whole, and the fields of the one that comes in parts. */
function takeParameters(
  builder: IrFunctionBuilder,
  { parameters, locals, spread, callerLocation }: Body,
  types: readonly RustType[],
) {
  const take = (type: TypeIndex): Value => {
    const kinds: readonly Piece[] = types[type]!.pieces ?? [[0, "i32"]];
    return kinds.map(([, kind], index) => builder.addParam(`arg${index}`, irTypeOf(carrierOf(kind))));
  };
  const whole = new Map<LocalIndex, Value>();
  let fields: (readonly [Place, Value])[] = [];
  for (let local = 1; local <= parameters; local++)
    if (local === spread?.local)
      fields = spread.fields.map(([offset, type]) => [
        placeBehind({ local, path: [], type }, offset, type),
        take(type),
      ]);
    else whole.set(local, take(locals[local]!));
  return { whole, fields, callerLocation: callerLocation === undefined ? undefined : take(callerLocation)[0] };
}

/** `base`: the address of the frame. What takes no memory still has one. */
function enterFrame(numbers: Numbers, stackPointer: IrGlobalRef, { size, alignment }: Frame) {
  const { builder } = numbers;
  if (size === 0) return { base: numbers.word(alignment), leaveFrame: () => {} };
  const before = builder.emitGlobalGet(stackPointer, I32);
  const below = numbers.binary("sub", "i32", before, numbers.word(size));
  const base = alignment > STACK_ALIGNMENT ? numbers.binary("and", "i32", below, numbers.word(-alignment)) : below;
  builder.emitGlobalSet(stackPointer, base);
  return { base, leaveFrame: () => builder.emitGlobalSet(stackPointer, before) };
}

function lowerStatement(fn: FunctionBody, statement: Statement): void {
  if ("value" in statement) lowerAssignment(fn, statement.to, statement.value);
  else if (isCall(statement)) lowerCall(fn, statement);
  else if (isIntrinsic(statement)) lowerIntrinsic(fn, statement);
  else if ("assert" in statement) lowerAssertion(fn, statement);
  else if ("dropDyn" in statement) lowerDropDyn(fn, statement.dropDyn);
  else fn.refuse(statement.unsupported);
}

function isEqual(numbers: Numbers, value: Value, kind: NumberKind, text: string): IrValueId {
  if (value.length > 1) {
    const bits = BigInt(text);
    const constant = [numbers.constant(kind, BigInt.asUintN(64, bits)), numbers.constant(kind, bits >> 64n)] as const;
    return comparedWide(numbers, "Eq", false, [value[0]!, value[1]!], constant);
  }
  const carrier = carrierOf(kind) as "i32" | "i64";
  if (text === "0") return numbers.isZero(value[0]!, carrier);
  return numbers.binary("eq", carrier, value[0]!, numbers.constant(kind, text));
}

type Switch = Extract<End, { switch: unknown }>;

/** The ways of a switch in the order of its cases. The last one is taken for every value that is no case. */
function casesOf({ blocks }: Body, { cases, otherwise }: Switch): { values: readonly string[]; to: BlockIndex }[] {
  const ways = new Map<BlockIndex, string[]>();
  for (const [value, to] of cases) if (to !== otherwise && blocks[to]) ways.set(to, [...(ways.get(to) ?? []), value]);
  const all = [...ways].map(([to, values]) => ({ values, to }));
  const other = blocks[otherwise];
  const neverComes = !other || (other.end === "unreachable" && other.code.length === 0);
  return neverComes && all.length > 0 ? all : [...all, { values: [], to: otherwise }];
}

function waysFrom(body: Body, end: End): readonly BlockIndex[] {
  if (typeof end === "string") return [];
  return "goto" in end ? [end.goto] : casesOf(body, end).map(({ to }) => to);
}

function lowerSwitch(fn: FunctionBody, end: Switch, go: (target: BlockIndex) => void): void {
  const { numbers } = fn;
  const { builder, inside } = numbers;
  const ways = casesOf(fn.body, end);
  const last = ways.pop()!;
  if (ways.length === 0) {
    go(last.to);
    return;
  }
  const value = fn.value(end.switch);
  const type = fn.typeOf(end.switch);
  const { kind } = integerOf(type)!;
  if (carrierOf(kind) === "i32" && ways.length > 1) {
    const tests = ways.flatMap(({ values }) => values.map((text) => numbers.numberOf(kind, text)));
    // Several values of one way: all but its last one have nothing of their own, and go on into the next.
    const bodies = ways.flatMap(({ values, to }) => [...values.slice(1).map(() => []), inside(() => go(to))]);
    builder.emitSwitch({
      disc: value[0]!,
      discSlot: builder.declareSlot("switch", { kind: "i32" }),
      tests: [...tests, null],
      bodies: [...bodies, inside(() => go(last.to))],
      breakLabel: builder.freshLoopLabel(),
    });
    return;
  }
  const choose = ([way, ...others]: typeof ways): void => {
    if (!way) {
      go(last.to);
      return;
    }
    const matches = way.values.map((text) => isEqual(numbers, value, kind, text));
    const cond = matches.reduce((a, b) => numbers.binary("or", "i32", a, b));
    builder.emitIfStmt({ cond, then: inside(() => go(way.to)), else: inside(() => choose(others)) });
  };
  choose(ways);
}
