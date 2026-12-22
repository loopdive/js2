// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) One arm per neutral object operation. What traps on WasmGC traps here: reading through a null reference, an
// element outside its sequence, and a cast to a type the object does not have.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import type { ObjectOperation } from "../../wasm/model/neutral-instructions.js";
import { JS_NULL } from "../../shared/contracts/quickjs-layout.js";
import type { DeclaredTypes } from "./declared-types.js";
import { call, get, I32, i32, i64, op, set, tee, trapIf } from "./emit.js";
import type { Heap } from "./heap.js";
import type { Operand, OperandStack } from "./operand-stack.js";
import { type Layouts, load, store } from "./record-layout.js";
import type { TypeTests } from "./type-tests.js";
import { boxAddress, isNull, unboxAddress } from "./value-code.js";

/** What the lowering of one module's functions shares. */
export interface ObjectModule {
  readonly types: DeclaredTypes;
  readonly layouts: Layouts;
  readonly heap: Heap;
  readonly tests: TypeTests;
}
export type CoreKind = "i32" | "i64" | "f32" | "f64";
/** Extra locals of a function. Code that sets a scratch local reads it before anything else is lowered. */
export interface ScratchLocals {
  scratch(kind: CoreKind, slot?: number): number;
  fresh(kind: CoreKind): number;
}

const JS_VALUE: ValType = { kind: "externref" };
const ANY_OBJECT: ValType = { kind: "anyref" };
const reference = (typeIdx: number): ValType => ({ kind: "ref", typeIdx });
const isNullable = (type: ValType): boolean => type.kind !== "ref" && type.kind !== "ref_extern";
const nonNull = (type: ValType): ValType => (type.kind === "ref_null" ? { ...type, kind: "ref" } : type);

export class ObjectLowering {
  readonly #module: ObjectModule;
  readonly #types: DeclaredTypes;
  readonly #locals: ScratchLocals;

  constructor(module: ObjectModule, locals: ScratchLocals) {
    this.#module = module;
    this.#types = module.types;
    this.#locals = locals;
  }

  #kind(type: ValType): CoreKind {
    return this.#types.carrier(type).kind as CoreKind;
  }

  /** Give the operand the carrier `type` has, directly behind its producer. */
  convert(operand: Operand, type: ValType): void {
    const from = operand.type;
    if (this.#types.isValue(type) && !this.#types.isValue(from) && (from.kind === "ref" || from.kind === "ref_null")) {
      const nullable = from.kind === "ref_null" ? { scratch: this.#locals.scratch("i32") } : undefined;
      operand.behind.push(...boxAddress(this.#types.tag(from.typeIdx), nullable));
    } else if (this.#kind(from) !== this.#kind(type))
      throw new Error(`linear backend: ${JSON.stringify(from)} does not convert to ${JSON.stringify(type)}`);
    operand.type = type;
  }
  popAs(stack: OperandStack, type: ValType): void {
    this.convert(stack.pop(), type);
  }

  lower(instr: ObjectOperation, stack: OperandStack): void {
    const { heap } = this.#module;
    switch (instr.op) {
      case "record.new":
        for (const field of [...this.#types.record(instr.type).fields].reverse()) this.popAs(stack, field.type);
        this.#produce(stack, [call(heap.record(instr.type))], reference(instr.type));
        break;
      case "record.get":
        this.#popAddress(stack);
        this.#produce(stack, load(this.#field(instr)), this.#types.record(instr.type).fields[instr.field]!.type);
        break;
      case "record.set":
        this.popAs(stack, this.#types.record(instr.type).fields[instr.field]!.type);
        this.#toAddress(stack.pop());
        stack.emit(store(this.#field(instr)));
        break;
      case "sequence.new_default":
        this.popAs(stack, I32);
        this.#produce(stack, [call(heap.sequence(instr.type))], reference(instr.type));
        break;
      case "sequence.new_fixed":
        this.#fixedSequence(instr.type, instr.length, stack);
        break;
      case "sequence.get":
      case "sequence.get_unsigned":
        this.#readElement(instr.type, stack);
        break;
      case "sequence.set":
        this.#writeElement(instr.type, stack);
        break;
      case "sequence.length": {
        const { typeIdx } = stack.peek().type as { typeIdx: number };
        this.#popAddress(stack);
        this.#produce(stack, load(this.#module.layouts.sequence(typeIdx).length), I32);
        break;
      }
      case "sequence.copy":
        for (const type of [I32, I32]) this.popAs(stack, type);
        this.#toAddress(stack.pop());
        this.popAs(stack, I32);
        this.#toAddress(stack.pop());
        stack.emit([call(heap.copy(instr.to, instr.from))]);
        break;
      case "object.null": {
        const type: ValType = instr.type === undefined ? ANY_OBJECT : { kind: "ref_null", typeIdx: instr.type };
        this.#produce(stack, [this.#types.isValue(type) ? i64(JS_NULL) : i32(0)], type);
        break;
      }
      case "object.is_null":
        this.#produce(stack, this.#isNull(stack.pop().type), I32);
        break;
      case "object.non_null": {
        const { type } = stack.pop();
        this.#produce(stack, this.#trapOnNull(type), nonNull(type));
        break;
      }
      case "object.same":
        this.#compare(stack);
        break;
      case "object.is":
        this.#produce(stack, this.#test(this.#popTested(instr.type, stack), instr.type), I32);
        break;
      case "object.as":
        this.#cast(instr.type, stack);
        break;
      case "value.to_object":
        this.popAs(stack, JS_VALUE);
        stack.push(ANY_OBJECT);
        break;
      case "value.from_object":
        this.popAs(stack, ANY_OBJECT);
        stack.push(JS_VALUE);
        break;
    }
  }

  #produce(stack: OperandStack, code: readonly Instr[], type: ValType): void {
    stack.emit(code);
    stack.push(type);
  }
  /** The type an element of the sequence has outside of it. */
  #element(type: number): ValType {
    const { element } = this.#types.sequence(type);
    return element.kind === "i8" || element.kind === "i16" ? I32 : element;
  }
  #field({ type, field }: { readonly type: number; readonly field: number }) {
    return this.#module.layouts.record(type).fields[field]!;
  }

  #isNull(type: ValType): Instr[] {
    return this.#types.isValue(type) ? isNull() : [op("i32.eqz")];
  }
  /** `[reference] -> [reference]`. */
  #trapOnNull(type: ValType): Instr[] {
    if (!isNullable(type)) return [];
    const held = this.#locals.scratch(this.#kind(type));
    return [tee(held), ...this.#isNull(type), trapIf(), get(held)];
  }
  /** `[reference] -> [address]`, not null. */
  #addressOf(type: ValType): Instr[] {
    return [...this.#trapOnNull(type), ...(this.#types.isValue(type) ? unboxAddress() : [])];
  }
  /** Turn the reference on top of the stack into its address. */
  #popAddress(stack: OperandStack): void {
    stack.emit(this.#addressOf(stack.pop().type));
  }
  /** The same for a reference other operands lie on: behind its producer. */
  #toAddress(operand: Operand): void {
    operand.behind.push(...this.#addressOf(operand.type));
  }

  #compare(stack: OperandStack): void {
    const right = stack.pop();
    const left = stack.pop();
    const asValues = this.#types.isValue(left.type) || this.#types.isValue(right.type);
    if (asValues) for (const operand of [left, right]) this.convert(operand, ANY_OBJECT);
    this.#produce(stack, [op(asValues ? "i64.eq" : "i32.eq")], I32);
  }

  /** Pop the operand of a test or a cast. One for a string looks at the tag, so its operand gets one. */
  #popTested(type: number, stack: OperandStack): ValType {
    const operand = stack.pop();
    if (this.#types.isValue(reference(type))) this.convert(operand, ANY_OBJECT);
    return operand.type;
  }
  /** `[reference of type `from`] -> [i32]`, false for null. */
  #test(from: ValType, type: number): Instr[] {
    if (this.#types.isValue(from)) return this.#module.tests.value(type, this.#locals.scratch("i64"));
    return this.#module.tests.address(type, this.#locals.scratch("i32"));
  }

  #cast(type: number, stack: OperandStack): void {
    const from = this.#popTested(type, stack);
    const target = reference(type);
    const held = this.#locals.scratch(this.#kind(from), 1);
    const unboxed = this.#types.isValue(from) && !this.#types.isValue(target);
    const checked = [tee(held), ...this.#test(from, type), op("i32.eqz"), trapIf(), get(held)];
    this.#produce(stack, [...checked, ...(unboxed ? unboxAddress() : [])], target);
  }

  /** Each element is stored as soon as it is computed, so the sequence is allocated behind the first of them. */
  #fixedSequence(type: number, length: number, stack: OperandStack): void {
    const { elements, elementSize } = this.#module.layouts.sequence(type);
    const element = this.#element(type);
    const sequence = this.#locals.fresh("i32");
    const allocate = [i32(length), call(this.#module.heap.sequence(type)), set(sequence)];
    const value = this.#locals.scratch(this.#kind(element), 2);
    for (let index = length - 1; index >= 0; index--) {
      const operand = stack.pop();
      this.convert(operand, element);
      const at = { ...elements, offset: elements.offset + index * elementSize };
      operand.behind.push(set(value), ...(index ? [] : allocate), get(sequence), get(value), ...store(at));
    }
    this.#produce(stack, [...(length ? [] : allocate), get(sequence)], reference(type));
  }

  /** `[address, index] -> [address the element's offset counts from]`, trapping outside the sequence. */
  #elementBase(type: number): Instr[] {
    const { length, elementSize } = this.#module.layouts.sequence(type);
    const sequence = this.#locals.scratch("i32");
    const index = this.#locals.scratch("i32", 1);
    return [
      set(index),
      tee(sequence),
      ...load(length),
      get(index),
      op("i32.le_u"),
      trapIf(),
      get(sequence),
      get(index),
      i32(elementSize),
      op("i32.mul"),
      op("i32.add"),
    ];
  }

  #readElement(type: number, stack: OperandStack): void {
    this.popAs(stack, I32);
    this.#toAddress(stack.pop());
    const read = [...this.#elementBase(type), ...load(this.#module.layouts.sequence(type).elements)];
    this.#produce(stack, read, this.#element(type));
  }

  #writeElement(type: number, stack: OperandStack): void {
    const element = this.#element(type);
    this.popAs(stack, element);
    this.popAs(stack, I32);
    this.#toAddress(stack.pop());
    const value = this.#locals.scratch(this.#kind(element), 2);
    const { elements } = this.#module.layouts.sequence(type);
    stack.emit([set(value), ...this.#elementBase(type), get(value), ...store(elements)]);
  }
}
