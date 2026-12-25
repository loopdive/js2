// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Translates a function: its parameters, its blocks and their ends. */
import type { IrFunctionBuilder } from "../../ir/builder.js";
import type { IrValueId } from "../../ir/core/nodes.js";
import { irTypeOf } from "../addressed-module.js";
import { lowerAssignment } from "./assign.js";
import { lowerAssertion, lowerCall, lowerDropDyn } from "./calls.js";
import { writeFlow } from "./flow.js";
import { frameOf, STACK_ALIGNMENT } from "./frame.js";
import { FunctionBody, I32, integerOf, typeOfOperand } from "./function-body.js";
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
  placeBehind,
  type RustFunction,
  type RustType,
  type Statement,
} from "./mir.js";
import type { RustModule } from "./module.js";
import { carrierOf, Numbers } from "./numbers.js";
import { Places, type Value } from "./places.js";
import { isInMemory, parameterTypes, returnsInMemory } from "./signature.js";
import { comparedWide } from "./wide.js";

const RESULT = 0;

export function lowerFunction(
  module: RustModule,
  definition: RustFunction,
  body: Body,
  builder: IrFunctionBuilder,
): void {
  const { types, stackPointer } = module;
  const numbers = new Numbers(builder);
  const result = types[body.locals[RESULT]!]!;
  const resultAddress = returnsInMemory(result) ? builder.addParam("result", I32) : undefined;
  const parameters = parameterTypes(body).map((type) => takeParameter(builder, types[type]!));
  const callerLocation = body.callerLocation === undefined ? undefined : parameters.pop()![0];
  builder.openBlock();

  const given = new Map<LocalIndex, IrValueId>();
  if (isInMemory(result)) given.set(RESULT, resultAddress!);
  const { spread } = body;
  const first = (local: LocalIndex): number =>
    local - 1 + (spread && local > spread.local ? spread.fields.length - 1 : 0);
  for (let local = 1; local <= body.parameters; local++)
    if (local !== spread?.local && isInMemory(types[body.locals[local]!]!))
      given.set(local, parameters[first(local)]![0]!);

  const frame = frameOf(
    body,
    types,
    (operand) => typeOfOperand(body, operand),
    (local) => given.has(local),
  );
  const before = frame.size === 0 ? undefined : builder.emitGlobalGet(stackPointer, I32);
  // What takes no memory still has an address.
  const base =
    before === undefined
      ? numbers.word(STACK_ALIGNMENT)
      : numbers.binary("sub", "i32", before, numbers.word(frame.size));
  if (before !== undefined) builder.emitGlobalSet(stackPointer, base);
  const places = new Places(numbers, types, body.locals, frame, base, given);
  const fn = new FunctionBody(module, definition, body, numbers, places, frame, callerLocation);

  for (let local = 1; local <= body.parameters; local++) {
    if (local !== spread?.local) {
      if (!given.has(local)) places.write(places.local(local), parameters[first(local)]!);
      continue;
    }
    spread.fields.forEach(([offset, type], field) => {
      const place = placeBehind({ local, path: [], type }, offset, type);
      places.write(places.find(place), parameters[local - 1 + field]!);
    });
  }

  const leave = (): void => {
    const { pieces } = result;
    const value = pieces ? places.read(places.local(RESULT)) : [];
    const isReturned = resultAddress === undefined;
    if (!isReturned && pieces) places.write({ type: result, address: resultAddress, offset: 0 }, value);
    if (before !== undefined) builder.emitGlobalSet(stackPointer, before);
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

function takeParameter(builder: IrFunctionBuilder, { pieces }: RustType): Value {
  const kinds: readonly Piece[] = pieces ?? [[0, "i32"]];
  return kinds.map(([, kind], index) => builder.addParam(`arg${index}`, irTypeOf(carrierOf(kind))));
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
