// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9059) Writes objects into the initial values of globals. An initial value can contain other objects and name globals
// before it.

import { constant } from "../../../wasm/model/constants.js";
import { i32 } from "../../../wasm/model/instruction-builders.js";
import type { Instr, ValType } from "../../../wasm/model/instructions.js";
import type { GlobalDef } from "../../../wasm/model/module-records.js";
import { literalLength } from "../texts/literal-texts.js";
import { converted, isExternal, nullOf, type ObjectTypes, slotAt } from "./object-types.js";
import type { StartedHeap, StartedValue } from "./started-heap.js";

/** An object inside another one inside another one: engines limit how deep this goes. */
const MAX_DEPTH = 16;
/** Engines take no longer list of operands. */
export const MAX_FIXED_LENGTH = 10_000;

/** The code for a reference to an object: its global, or the object itself where there is one user. */
interface Reference {
  readonly code: readonly Instr[];
  readonly depth: number;
  readonly global?: number;
}

export class ConstantObjects {
  readonly globals: GlobalDef[] = [];
  /** Arrays of numbers that are too long for their elements to be in the code: they hold zeros so far. */
  readonly unfilled = new Set<number>();
  readonly #heap: StartedHeap;
  readonly #program: readonly GlobalDef<unknown>[];
  readonly #types: ObjectTypes;
  readonly #references = new Map<number, Reference>();

  /** The loader can also take a source descriptor from the text store. */
  fromGlobal(object: number, global: number): void {
    this.#references.set(object, { code: [{ op: "global.get", index: global }], depth: 0, global });
  }

  constructor(heap: StartedHeap, program: readonly GlobalDef<unknown>[], types: ObjectTypes) {
    this.#heap = heap;
    this.#program = program;
    this.#types = types;
  }

  /**
   * Writes the objects of `order`, each after the ones it refers to. One that `isShared` gets a global of its own.
   * A reference to an object that is not there yet is null. False when a constant expression cannot make an object.
   */
  write(order: readonly number[], isShared: (object: number) => boolean): boolean {
    const names = new Map(
      [...this.#heap.globals].flatMap(([index, value]) =>
        value.kind === "object" && this.#alwaysHolds(index) ? [[value.object, this.#program[index]!.name]] : [],
      ),
    );
    return order.every((object) => {
      const made = this.#object(object);
      if (!made) return false;
      this.#references.set(
        object,
        isShared(object) || made.depth > MAX_DEPTH || this.unfilled.has(object)
          ? this.#inGlobal(object, made, names.get(object))
          : made,
      );
      return true;
    });
  }

  /** The index of the program's global `index` in {@link globals}, or nothing for a number that is no constant. */
  place(index: number, value: StartedValue): number | undefined {
    const global = this.#program[index]!;
    if (value.kind === "object") {
      const own = this.#references.get(value.object)?.global;
      if (own !== undefined && this.#alwaysHolds(index)) return own;
    }
    const init = this.value(global.type, value)?.code;
    return init && this.globals.push({ ...global, init: [...init] }) - 1;
  }

  /** The code for what a slot of `type` holds. */
  value(type: ValType, value: StartedValue): Reference | undefined {
    if (value.kind === "function") return { code: [{ op: "ref.func", funcIdx: value.index }], depth: 0 };
    if (value.kind === "small-integer")
      return { code: converted([{ op: "i32.const", value: value.value }, { op: "ref.i31" }], type), depth: 0 };
    if (value.kind === "number") {
      const number = type.kind === "f64" ? constantNumber(value.value as bigint) : value.value;
      return number === undefined ? undefined : { code: [constant({ type, value: number })], depth: 0 };
    }
    const known = value.kind === "object" ? this.#references.get(value.object) : undefined;
    return known ? { ...known, code: converted(known.code, type) } : { code: [nullOf(type)!], depth: 0 };
  }

  #object(object: number): Reference | undefined {
    const { type: typeIdx, values } = this.#heap.objects[object]!;
    const definition = this.#types.get(typeIdx)!;
    if (values.length > MAX_FIXED_LENGTH) {
      if (nullOf(slotAt(definition, 0).type) || !slotAt(definition, 0).mutable) return undefined;
      this.unfilled.add(object);
      return { code: [i32(values.length), { op: "array.new_default", typeIdx }], depth: 0 };
    }
    const code: Instr[] = [];
    let depth = 0;
    for (const [position, value] of values.entries()) {
      const field = slotAt(definition, position);
      // The text store can move a source only while its initializer is separate.
      if (field.keepsSourceText && value.kind === "object") {
        const source = this.#references.get(value.object);
        if (source && literalLength(source.code, "kept") !== undefined)
          this.#references.set(value.object, this.#inGlobal(value.object, source));
      }
      const slot = this.value(field.type, value);
      if (!slot) return undefined;
      code.push(...slot.code);
      depth = Math.max(depth, slot.depth + 1);
    }
    code.push(
      definition.kind === "struct"
        ? { op: "struct.new", typeIdx }
        : { op: "array.new_fixed", typeIdx, length: values.length },
    );
    return { code, depth };
  }

  #inGlobal(object: number, { code }: Reference, name = `object ${object}`): Reference {
    const type = { kind: "ref", typeIdx: this.#heap.objects[object]!.type } as const;
    const global = this.globals.push({ name, type, mutable: false, init: [...code] }) - 1;
    return { code: [{ op: "global.get", index: global }], depth: 0, global };
  }

  /** A global that always holds one object can be the object's own. Only its type says more then. */
  #alwaysHolds(index: number): boolean {
    const { type, mutable } = this.#program[index]!;
    return !mutable && !isExternal(type);
  }
}

const INFINITY_BITS = 0x7ff0000000000000n;
const NAN_BITS = 0x7ff8000000000000n;
const word = new DataView(new ArrayBuffer(8));
/** A constant has the usual NaN only, and the program may give others a meaning. */
function constantNumber(bits: bigint): number | undefined {
  const magnitude = BigInt.asUintN(63, bits);
  if (magnitude > INFINITY_BITS && magnitude !== NAN_BITS) return undefined;
  word.setBigInt64(0, bits);
  return word.getFloat64(0);
}
