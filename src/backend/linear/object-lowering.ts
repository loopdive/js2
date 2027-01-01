// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) One arm per neutral object operation. What traps on WasmGC traps here: reading through a null reference, an
// element outside its sequence, and a cast to a type the object does not have.

import type { Instr, ValType } from "../../wasm/model/instructions.js";
import {
  ANY_OBJECT,
  COMPARABLE_OBJECT,
  type ElementAccess,
  type ObjectOperation,
  NO_OBJECT,
  type SequenceMatches,
  SMALL_INTEGER,
} from "../../wasm/model/neutral-instructions.js";
import { type ByteWidth, loadBytes } from "./byte-reads.js";
import { type DeclaredTypes, isNeverNull, withoutNull } from "./declared-types.js";
import { call, get, I32, i32, I64, i64, op, set, tee, trapIf } from "./emit.js";
import { countMatches, keepInEachLane } from "./element-matches.js";
import type { FunctionTable } from "./function-table.js";
import type { Heap } from "./heap.js";
import type { FieldOfLocal } from "./loop-fields.js";
import type { MemoryRegions } from "./memory-regions.js";
import { type Known, NULL } from "./known.js";
import type { Fact, LocalFacts } from "./local-facts.js";
import type { Operand, OperandStack, Proof } from "./operand-stack.js";
import type { Place, Places } from "./places.js";
import { expose, type PlaceFacts } from "./program-facts.js";
import { checkRange, type Layouts, load, store } from "./record-layout.js";
import type { SequenceScans } from "./sequence-scans.js";
import type { TypeTests } from "./type-tests.js";
import { boxAddress, boxSubtype, isNull, PRIMITIVES, unboxAddress } from "./value-code.js";

/** What the lowering of one module's functions shares. */
export interface ObjectModule {
  readonly types: DeclaredTypes;
  readonly layouts: Layouts;
  readonly heap: Heap;
  readonly regions: MemoryRegions;
  readonly scans: SequenceScans;
  readonly tests: TypeTests;
  readonly functions: FunctionTable;
  readonly places: Places;
  /** What is known of the places. */
  readonly facts: PlaceFacts;
}
/** A function is called where calls are: in `function-lowering.ts`. */
export type StoredObjectOperation = Exclude<ObjectOperation, { op: "function.call" | "function.tail_call" }>;
export type CoreKind = "i32" | "i64" | "f32" | "f64" | "v128";
/** The locals of a function. Code that sets a scratch local reads it before anything else is lowered. */
export interface FunctionLocals {
  readonly facts: LocalFacts;
  scratch(kind: CoreKind, slot?: number): number;
  fresh(kind: CoreKind): number;
  /** The variable that holds the field in the loops around. */
  kept(field: FieldOfLocal): number | undefined;
  /**
   * (#9205) A new local for the address of a record that the function gives back when it returns, with that code; or
   * undefined where it cannot.
   */
  temporary(giveBack: (address: number) => Instr[]): number | undefined;
}

const V128: ValType = { kind: "v128" };
const JS_VALUE: ValType = { kind: "externref" };
const OBJECT: ValType = { kind: "anyref" };
/** The numbers behind each sequence among a scan's operands, the last sequence first. */
const NUMBERS_BEHIND_SEQUENCES = { equal: [2, 1], search: [4, 1], find: [3] } as const;
const reference = (typeIdx: number): ValType => ({ kind: "ref", typeIdx });

export class ObjectLowering {
  readonly #module: ObjectModule;
  readonly #types: DeclaredTypes;
  readonly #locals: FunctionLocals;

  constructor(module: ObjectModule, locals: FunctionLocals) {
    this.#module = module;
    this.#types = module.types;
    this.#locals = locals;
  }

  #kind(type: ValType): CoreKind {
    return this.#types.carrier(type).kind as CoreKind;
  }

  /**
   * Give the operand the carrier `type` has, directly behind its producer. A type that has no null is a promise the
   * later reads rely on, so an operand that may be null does not pass for one.
   */
  convert(operand: Operand, type: ValType): void {
    const from = operand.type;
    operand.known = this.known(operand);
    if (isNeverNull(type) && !operand.known.nonNull)
      throw new Error(`linear backend: a value that may be null is used as ${JSON.stringify(type)}`);
    if (this.#types.isValue(type) && !this.#types.isValue(from) && (from.kind === "ref" || from.kind === "ref_null")) {
      operand.behind.push(...this.#box(from.typeIdx, !operand.known.nonNull));
    } else if (this.#kind(from) !== this.#kind(type))
      throw new Error(`linear backend: ${JSON.stringify(from)} does not convert to ${JSON.stringify(type)}`);
    operand.type = type;
  }
  /** `[address] -> [jsvalue]`. */
  #box(type: number, nullable: boolean): Instr[] {
    const { nil } = this.#types.encoding;
    // The type's one value is null.
    if (type === NO_OBJECT) return [op("drop"), i64(nil)];
    const { first, last } = this.#types.tags(type);
    if (first !== last) return boxSubtype(this.#locals.scratch("i32"), nullable ? nil : undefined);
    return boxAddress(first, nullable ? { scratch: this.#locals.scratch("i32"), nil } : undefined);
  }
  popAs(stack: OperandStack, type: ValType): Operand {
    const operand = stack.pop();
    this.convert(operand, type);
    return operand;
  }

  /** Take an operand that goes to `place`. */
  popTo(place: Place, stack: OperandStack, type: ValType): void {
    this.#module.facts.write(place, type, this.popAs(stack, type).known);
  }
  #writeField(owner: number, field: number, stack: OperandStack): ValType {
    const { type } = this.#types.record(owner).fields[field]!;
    const identity = this.#module.layouts.record(owner).fields[field]!.storage === "identity";
    if (identity && !this.#isProven(stack.peek(), SMALL_INTEGER))
      throw new Error("linear backend: invalid object identity");
    this.popTo(this.#module.places.field(owner, field), stack, type);
    // The barrier needs only the carrier for a value that can never be an address.
    return identity ? I64 : type;
  }
  /** An operand comes from `place`. */
  pushFrom(place: Place, stack: OperandStack, type: ValType): void {
    stack.push(type, { known: this.#module.facts.read(place, type) });
  }

  /** What the declared type of an operand and the facts about it say. */
  known({ type, known }: Operand): Known {
    const nonNull = known.nonNull || isNeverNull(type);
    const declared = type.kind === "ref" || type.kind === "ref_null" ? type.typeIdx : undefined;
    return { nonNull, type: known.type ?? declared };
  }
  /** `known`, said of the variable the operand was read from. */
  #facts({ of }: Operand, known: Known): Fact[] {
    return of ? [{ of, known }] : [];
  }
  /** `known` holds from here on. */
  #learn(operand: Operand, known: Known): void {
    this.#locals.facts.learn(this.#facts(operand, known));
  }
  /** Whether the operand is null or certainly of `type`. */
  #isProven(operand: Operand, type: number): boolean {
    const known = this.known(operand).type;
    // Every object there is counts as these two.
    if (known === NO_OBJECT || known === type || type === ANY_OBJECT || type === COMPARABLE_OBJECT) return true;
    return known !== undefined && known >= 0 && type >= 0 && this.#types.isSubtype(known, type);
  }

  /** `[fields…] -> [address]`. */
  #makeRecord({ type, isTemporary }: { readonly type: number; readonly isTemporary?: boolean }): Instr[] {
    const { heap } = this.#module;
    const held = isTemporary ? this.#locals.temporary((address) => heap.giveBack(type, address)) : undefined;
    if (held !== undefined) return [...heap.temporaryRecord(type), tee(held)];
    return type === heap.reusedObject ? heap.temporaryRecord(type) : heap.record(type);
  }

  lower(instr: StoredObjectOperation, stack: OperandStack): void {
    const { heap, places } = this.#module;
    switch (instr.op) {
      case "record.new": {
        if (this.#types.role(instr.type) === "cache") throw new Error("linear backend: a cache made at run time");
        const { fields } = this.#types.record(instr.type);
        for (let field = fields.length - 1; field >= 0; field--) this.#writeField(instr.type, field, stack);
        const primitive = this.#types.primitive(instr.type);
        const code = primitive ? PRIMITIVES[primitive].box() : this.#makeRecord(instr);
        this.#produce(stack, code, reference(instr.type));
        break;
      }
      case "record.get": {
        const layout = this.#field(instr);
        const primitive = this.#types.primitive(instr.type);
        if (primitive) stack.emit([...this.#trapOnNull(stack.pop()), ...PRIMITIVES[primitive].unbox()]);
        else {
          const { of } = stack.peek();
          const kept = of && this.#locals.kept({ ...instr, local: of.local });
          this.#popAddress(stack);
          stack.emit(kept === undefined ? load(layout) : [op("drop"), get(kept)]);
        }
        // A constructor may copy the identity before the first round of value analysis.
        const { type } = this.#types.record(instr.type).fields[instr.field]!;
        const result = layout.storage === "identity" ? ({ kind: "ref_null", typeIdx: SMALL_INTEGER } as const) : type;
        this.pushFrom(places.field(instr.type, instr.field), stack, result);
        break;
      }
      case "record.set": {
        const type = this.#writeField(instr.type, instr.field, stack);
        const { nonNull = false } = this.known(this.#unboxBelow(stack));
        stack.emit([...this.#beforeWrite(instr.type, type, nonNull), ...store(this.#field(instr))]);
        break;
      }
      case "sequence.new":
        for (const type of [I32, this.#element(instr.type)]) this.popAs(stack, type);
        this.#produce(stack, [call(heap.filled(instr.type))], reference(instr.type));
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
        this.readElement(instr, stack);
        break;
      case "sequence.set":
        this.#writeElement(instr, stack);
        break;
      case "sequence.get_lanes": {
        const element = this.#elementAddress(instr.type, stack);
        this.#produce(stack, [{ op: "v128.load", ...element }], V128);
        break;
      }
      case "sequence.set_lanes": {
        const value = this.#locals.scratch("v128");
        this.popAs(stack, V128);
        stack.emit([set(value)]);
        const element = this.#elementAddress(instr.type, stack);
        stack.emit([get(value), { op: "v128.store", ...element }]);
        break;
      }
      case "sequence.length": {
        const { typeIdx } = stack.peek().type as { typeIdx: number };
        this.#popAddress(stack);
        this.#produce(stack, load(this.#module.layouts.sequence(typeIdx).length), I32);
        break;
      }
      case "sequence.copy":
        for (const type of [I32, I32]) this.popAs(stack, type);
        this.#unboxBelow(stack);
        this.popAs(stack, I32);
        this.#unboxBelow(stack);
        stack.emit([call(heap.copy(instr.to, instr.from))]);
        break;
      case "sequence.fill":
        for (const type of [I32, this.#element(instr.type), I32]) this.popAs(stack, type);
        this.#unboxBelow(stack);
        stack.emit([call(heap.fill(instr.type))]);
        break;
      case "sequence.scan": {
        for (const numbers of NUMBERS_BEHIND_SEQUENCES[instr.scan]) {
          for (let count = 0; count < numbers; count++) this.popAs(stack, I32);
          this.#unboxBelow(stack);
        }
        this.#produce(stack, [call(this.#module.scans[instr.scan](instr.type))], I32);
        break;
      }
      case "sequence.matches":
        this.#countMatches(instr, stack);
        break;
      case "object.null":
        this.#null(instr.type === undefined ? OBJECT : { kind: "ref_null", typeIdx: instr.type }, stack);
        break;
      case "object.is_null":
        this.#testNull(stack);
        break;
      case "object.non_null": {
        const operand = stack.pop();
        const { type, of, known } = operand;
        this.#produce(stack, this.#trapOnNull(operand), withoutNull(type), {
          of,
          known: { ...known, nonNull: true },
        });
        break;
      }
      case "object.temporary": {
        const { type } = stack.pop();
        const held = this.#locals.temporary((address) => heap.giveBackObject(address));
        stack.emit(held === undefined ? [op("drop")] : [...heap.addressOf(type), set(held)]);
        break;
      }
      case "object.same":
        this.#compare(stack);
        break;
      case "object.is":
        // Every object there is can be compared.
        if (instr.nullable) {
          stack.pop();
          this.#produce(stack, [op("drop"), i32(1)], I32);
        } else this.#test(instr.type, stack);
        break;
      case "object.as":
        this.#cast(instr, stack);
        break;
      case "value.null":
        this.#null(JS_VALUE, stack);
        break;
      case "value.to_object":
        this.#retype(JS_VALUE, OBJECT, stack);
        break;
      case "value.from_object":
        this.#retype(OBJECT, JS_VALUE, stack);
        break;
      case "integer.box":
        this.popAs(stack, I32);
        this.#produce(stack, this.#types.encoding.integer.box(), reference(SMALL_INTEGER));
        break;
      case "integer.unbox":
        this.#produce(stack, [...this.#trapOnNull(stack.pop()), ...this.#types.encoding.integer.unbox()], I32);
        break;
      case "function.null":
        this.#null({ kind: "funcref" }, stack);
        break;
      case "function.value": {
        const { index, slot, type } = this.#module.functions.value(instr.function);
        expose(this.#module, index, this.#types.signature(type));
        this.#produce(stack, [i32(slot)], reference(type));
        break;
      }
    }
  }

  #produce(stack: OperandStack, code: readonly Instr[], type: ValType, proof?: Proof): void {
    stack.emit(code);
    stack.push(type, proof);
  }
  /** Both types have the same carrier, so the operand stays what it is. */
  #retype(from: ValType, to: ValType, stack: OperandStack): void {
    const { of, known } = this.popAs(stack, from);
    stack.push(to, { of, known });
  }
  #null(type: ValType, stack: OperandStack): void {
    this.#produce(stack, [this.#types.null(type)], type, { known: NULL });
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
    return this.#types.isValue(type) ? isNull(this.#types.encoding) : [op("i32.eqz")];
  }
  /** `[reference] -> [reference]`. */
  #trapOnNull(operand: Operand): Instr[] {
    if (this.known(operand).nonNull) return [];
    this.#learn(operand, { nonNull: true });
    const held = this.#locals.scratch(this.#kind(operand.type));
    return [tee(held), ...this.#isNull(operand.type), trapIf(), get(held)];
  }
  /** Turn the reference on top of the stack into its address, which is not null. */
  #popAddress(stack: OperandStack): void {
    const operand = stack.pop();
    stack.emit([...this.#trapOnNull(operand), ...(this.#types.isValue(operand.type) ? unboxAddress() : [])]);
  }
  /**
   * The same for a reference other operands lie on, but it may be null, whose address is zero: the operation must trap
   * then, and only after the other operands have run, because one of them may throw.
   */
  #unboxBelow(stack: OperandStack): Operand {
    const operand = stack.pop();
    if (this.#types.isValue(operand.type)) operand.behind.push(...unboxAddress());
    this.#learn(operand, { nonNull: true });
    return operand;
  }
  /** `[address, value of `type`] -> [address, value]`: what a write into a record of the type `into` needs. */
  #beforeWrite(into: number, type: ValType, nonNull: boolean): Instr[] {
    const address = this.#locals.scratch("i32");
    const value = this.#locals.scratch(this.#kind(type), 2);
    const { regions } = this.#module;
    const isCached = this.#types.role(into) === "cache" && this.#types.isReference(type);
    const written = isCached ? regions.cached(address, into) : regions.written(address, value, type, into);
    if (nonNull && !written.length) return [];
    const hold = nonNull ? [set(address)] : [tee(address), op("i32.eqz"), trapIf()];
    return [set(value), ...hold, ...written, get(address), get(value)];
  }

  #compare(stack: OperandStack): void {
    const right = stack.pop();
    const left = stack.pop();
    const asValues = this.#types.isValue(left.type) || this.#types.isValue(right.type);
    if (asValues) for (const operand of [left, right]) this.convert(operand, OBJECT);
    this.#produce(stack, [op(asValues ? "i64.eq" : "i32.eq")], I32);
  }

  #testNull(stack: OperandStack): void {
    const operand = stack.pop();
    if (this.known(operand).nonNull) {
      this.#produce(stack, [op("drop"), i32(0)], I32);
      return;
    }
    const whenFalse = this.#facts(operand, { nonNull: true });
    this.#produce(stack, this.#isNull(operand.type), I32, { outcome: { whenTrue: [], whenFalse } });
  }
  /** `[reference of type `from`] -> [i32]`, false for null, which it is not if `nonNull`. */
  #isOf(from: ValType, type: number, nonNull = false): Instr[] {
    if (this.#types.isValue(from)) return this.#module.tests.value(type, this.#locals.scratch("i64"));
    return this.#module.tests.address(type, this.#locals.scratch("i32"), nonNull);
  }
  /** A test for a string looks at the tag, so its operand gets one. */
  #convertTested(operand: Operand, type: number): void {
    if (this.#types.isValue(reference(type))) this.convert(operand, OBJECT);
  }
  #test(type: number, stack: OperandStack): void {
    const operand = stack.pop();
    const { nonNull } = this.known(operand);
    const proven = this.#isProven(operand, type);
    if (proven && nonNull) {
      this.#produce(stack, [op("drop"), i32(1)], I32);
      return;
    }
    this.#convertTested(operand, type);
    const test = proven ? [...this.#isNull(operand.type), op("i32.eqz")] : this.#isOf(operand.type, type, nonNull);
    const whenTrue = this.#facts(operand, { nonNull: true, type: proven ? undefined : type });
    this.#produce(stack, test, I32, { outcome: { whenTrue, whenFalse: [] } });
  }

  #cast({ type, nullable, proven }: Extract<ObjectOperation, { op: "object.as" }>, stack: OperandStack): void {
    const operand = stack.pop();
    const before = this.known(operand);
    const isLearnt = this.#isProven(operand, type);
    this.#convertTested(operand, type);
    const from = operand.type;
    const target: ValType = { kind: nullable ? "ref_null" : "ref", typeIdx: type };
    const known: Known = { nonNull: before.nonNull || !nullable, type: isLearnt ? before.type : type };
    if (!isLearnt && !proven) stack.emit(this.#checked(from, type, nullable ?? false, before.nonNull));
    else if (!nullable) stack.emit(this.#trapOnNull(operand));
    this.#learn(operand, known);
    // The payload of the null `JSValue` is zero, the null address.
    const unboxed = this.#types.isValue(from) && !this.#types.isValue(target);
    this.#produce(stack, unboxed ? unboxAddress() : [], target, { of: operand.of, known });
  }
  /** `[reference] -> [reference]`: traps unless it is of `type`, or null where that is allowed. */
  #checked(from: ValType, type: number, nullable: boolean, nonNull = false): Instr[] {
    const held = this.#locals.scratch(this.#kind(from), 1);
    const isNullToo = nullable && !nonNull ? [get(held), ...this.#isNull(from), op("i32.or")] : [];
    return [tee(held), ...this.#isOf(from, type, nonNull), ...isNullToo, op("i32.eqz"), trapIf(), get(held)];
  }

  /** Each element is stored as soon as it is computed, so the sequence is allocated behind the first of them. */
  #fixedSequence(type: number, length: number, stack: OperandStack): void {
    const { elements, elementSize } = this.#module.layouts.sequence(type);
    const element = this.#element(type);
    const sequence = this.#locals.fresh("i32");
    const { heap } = this.#module;
    const allocate = [i32(length), call(heap.zeroed(type)), set(sequence)];
    const value = this.#locals.scratch(this.#kind(element), 2);
    for (let index = length - 1; index >= 0; index--) {
      const operand = stack.pop();
      this.convert(operand, element);
      const at = { ...elements, offset: elements.offset + index * elementSize };
      operand.behind.push(
        set(value),
        ...(index ? [] : allocate),
        get(sequence),
        get(value),
        ...heap.adjacent.element(store(at)),
      );
    }
    this.#produce(stack, [...(length ? [] : allocate), get(sequence)], reference(type));
  }

  /**
   * `[address, index] -> [address, index]`: traps outside of the sequence. Null needs no test of its own: its length is
   * zero or lies outside of memory.
   */
  #testIndex(type: number, maskedIndex?: true, width?: ByteWidth): Instr[] {
    const sequence = this.#locals.scratch("i32");
    const index = this.#locals.scratch("i32", 1);
    const layout = this.#module.layouts.sequence(type);
    const compare = maskedIndex ? [op("i32.eqz")] : [get(index), op("i32.le_u")];
    const check = width
      ? [set(sequence), ...checkRange(sequence, index, { constant: width }, layout)]
      : [tee(sequence), ...load(layout.length), ...compare, trapIf()];
    return [set(index), ...check, get(sequence), get(index)];
  }

  /** A proven index skips the check for one element only. A wider read needs the whole range. */
  #elementBase({ type, inBounds, maskedIndex }: Omit<ElementAccess, "op">, width?: ByteWidth): Instr[] {
    const { elementSize } = this.#module.layouts.sequence(type);
    const check = inBounds && !width ? [] : this.#testIndex(type, maskedIndex, width);
    return [...check, i32(elementSize), op("i32.mul"), op("i32.add")];
  }

  /** `[sequence, index] -> [address]` of an index that is in bounds, and how an instruction names the element there. */
  #elementAddress(type: number, stack: OperandStack): { readonly align: number; readonly offset: number } {
    this.popAs(stack, I32);
    this.#unboxBelow(stack);
    stack.emit(this.#elementBase({ type, inBounds: true }));
    const { elements, elementSize } = this.#module.layouts.sequence(type);
    return { align: Math.log2(elementSize), offset: elements.offset };
  }

  readElement(access: ElementAccess, stack: OperandStack, width?: ByteWidth): void {
    this.popAs(stack, I32);
    this.#unboxBelow(stack);
    const { elements } = this.#module.layouts.sequence(access.type);
    const read = width ? loadBytes(width, elements.offset) : load(elements);
    this.#produce(stack, [...this.#elementBase(access, width), ...read], width ? I64 : this.#element(access.type));
  }

  #countMatches(instr: SequenceMatches, stack: OperandStack): void {
    const { type } = instr;
    const address = this.#locals.scratch("i32");
    const values = this.#locals.scratch("v128");
    for (const operand of [I32, I32]) this.popAs(stack, operand);
    this.#unboxBelow(stack);
    const kept = [...keepInEachLane(values), ...this.#elementBase({ type, inBounds: true }), set(address)];
    const count = countMatches(instr, this.#module.layouts.sequence(type), { address, values });
    this.#produce(stack, [...kept, ...count], I32);
  }

  #writeElement(access: ElementAccess, stack: OperandStack): void {
    const element = this.#element(access.type);
    for (const operand of [element, I32]) this.popAs(stack, operand);
    this.#unboxBelow(stack);
    const address = this.#locals.scratch("i32");
    const value = this.#locals.scratch(this.#kind(element), 2);
    const { elements } = this.#module.layouts.sequence(access.type);
    // An address inside of the sequence says as well as its own whether a region made it.
    const written = this.#module.regions.written(address, value, element);
    stack.emit([set(value), ...this.#elementBase(access), tee(address), ...written, get(value), ...store(elements)]);
  }
}
