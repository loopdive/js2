// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The calls of the MIR: of a known function, through a pointer, and through the table of a `dyn` value. */
import type { Signature } from "@loopdive/js2-core/frontend/addressed-module.js";
import { irTypeOf } from "@loopdive/js2-core/frontend/machine-code.js";
import type { IrFuncRef } from "@loopdive/js2-core/ir/core/value-references.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import { copyBytes } from "./bytes.js";
import type { FunctionBody } from "./function-body.js";
import { type Assertion, type Call, type Operand, type Place, type RustType, WORD } from "./mir.js";
import type { Location, Value } from "./places.js";
import { NOTHING, returnsInMemory, signatureOf } from "./signature.js";

export function lowerCall(fn: FunctionBody, call: Call): void {
  const { module } = fn;
  const to = call.to && fn.places.find(call.to);
  const passed = call.arguments.map((operand) => passedValue(fn, operand));
  if ("call" in call) {
    const callee = module.function(call.call);
    if (callee) writeCall(fn, callee.ref, passed.flat(), callee.result, to);
    return;
  }
  const types = call.arguments.map((operand) => fn.typeOf(operand));
  const result = to?.type ?? NOTHING;
  if ("callPointer" in call) {
    callAddress(fn, fn.number(call.callPointer), signatureOf(types, result), passed.flat(), result, to);
    return;
  }
  // The function takes the value behind the pointer, and does not need the table.
  const [[data, table], ...others] = passed as [Value, ...Value[]];
  const callee = fn.numbers.builder.emitMemoryLoad("int32", table!, call.callVirtual * WORD);
  const signature = signatureOf([{ ...NOTHING, pieces: [[0, "i32"]] }, ...types.slice(1)], result);
  callAddress(fn, callee, signature, [data!, ...others.flat()], result, to);
}

/** What the callee changes is a copy, unless the value ends with the call. */
function passedValue(fn: FunctionBody, operand: Operand): Value {
  const value = fn.value(operand);
  const copy = fn.frame.copies.get(operand);
  if (copy === undefined) return value;
  const { numbers, places } = fn;
  const type = fn.typeOf(operand);
  const address = places.addressOf(places.inFrame(copy, type));
  copyBytes(numbers, address, value[0]!, type.size);
  return [address];
}

/** Pointers to functions are numbers, which a function for each signature takes apart. */
export function callAddress(
  fn: FunctionBody,
  callee: IrValueId,
  signature: Signature,
  passed: Value,
  result: RustType,
  to: Location | undefined,
): void {
  writeCall(fn, fn.module.dispatcher(signature), [callee, ...passed], result, to, 1);
}

/** `before`: how many of the arguments stand in front of the address of the result. */
function writeCall(
  fn: FunctionBody,
  ref: IrFuncRef,
  passed: Value,
  result: RustType,
  to: Location | undefined,
  before = 0,
): void {
  const { places } = fn;
  const { builder } = fn.numbers;
  if (!returnsInMemory(result)) {
    const only = signatureOf([], result).result;
    if (!only) return void builder.emitCall(ref, passed, null);
    const value = builder.emitCall(ref, passed, irTypeOf(only));
    if (to) places.write(to, [value]);
    return;
  }
  const isDirect = to !== undefined && "address" in to;
  const target = isDirect ? to : places.inFrame(fn.frame.scratch, result);
  builder.emitCall(ref, [...passed.slice(0, before), places.addressOf(target), ...passed.slice(before)], null);
  if (!isDirect && to) places.write(to, places.read(target));
}

export function lowerAssertion(fn: FunctionBody, { assert, expected, panic }: Assertion): void {
  const { numbers } = fn;
  const holds = fn.number(assert);
  fn.isTrue(expected ? numbers.not(holds) : holds, () => {
    lowerCall(fn, { call: panic.function, arguments: panic.arguments });
    fn.trap();
  });
}

/** The first word of the table is the function that drops the value, or zero for one that needs none. */
export function lowerDropDyn(fn: FunctionBody, { addressOf }: { readonly addressOf: Place }): void {
  const { numbers, places } = fn;
  const [data, table] = places.pointerTo(places.find(addressOf));
  const drop = numbers.builder.emitMemoryLoad("int32", table!, 0);
  fn.isTrue(drop, () => callAddress(fn, drop, { parameters: ["i32"], result: undefined }, [data!], NOTHING, undefined));
}
