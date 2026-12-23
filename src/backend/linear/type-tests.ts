// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8381) Run-time type tests. A `JSValue` is told by its tag and, where several types share the tag, by the type's
// number in the block header: a type and its subtypes are one interval of numbers.

import type { Instr } from "../../wasm/model/instructions.js";
import { SMALL_INTEGER } from "../../wasm/model/neutral-instructions.js";
import { JS_TAG } from "../../shared/contracts/quickjs-layout.js";
import type { DeclaredTypes } from "./declared-types.js";
import { get, I32, i32, op, tee, when } from "./emit.js";
import type { FunctionTable } from "./function-table.js";
import { HEADER_TYPE, load } from "./record-layout.js";
import { hasTag, isInteger, isNull, PRIMITIVES, unboxAddress } from "./value-code.js";

export class TypeTests {
  readonly #types: DeclaredTypes;
  readonly #functions: FunctionTable;
  readonly #tagDecides = new Map<number, boolean>();

  constructor(types: DeclaredTypes, functions: FunctionTable) {
    this.#types = types;
    this.#functions = functions;
  }

  /** Whether every object with `type`'s tag is a `type`. */
  #decidedByTag(type: number): boolean {
    let decided = this.#tagDecides.get(type);
    if (decided === undefined) {
      const tag = this.#types.tag(type);
      decided = this.#types
        .objects()
        .every((other) => this.#types.tag(other) !== tag || this.#types.isSubtype(other, type));
      this.#tagDecides.set(type, decided);
    }
    return decided;
  }

  /** `[address] -> [i32]`; the address is not null. */
  #hasNumber(type: number): Instr[] {
    const { first, last } = this.#types.range(type);
    const inRange = first === last ? [op("i32.eq")] : [op("i32.sub"), i32(last - first), op("i32.le_u")];
    return [...load(HEADER_TYPE), i32(first), ...inRange];
  }

  /** `[jsvalue] -> [i32]`, false for null. `scratch` is an i64 local. */
  value(type: number, scratch: number): Instr[] {
    if (type === SMALL_INTEGER) return isInteger(this.#types.privateTags);
    if (type < 0) return [...isNull(this.#types.nullValue), op("i32.eqz")];
    if (this.#types.role(type) === "string") return hasTag(JS_TAG.STRING, JS_TAG.STRING_ROPE);
    const primitive = this.#types.primitive(type);
    if (primitive) return PRIMITIVES[primitive].test(this.#types.privateTags);
    const tag = this.#types.tag(type);
    if (tag >= JS_TAG.FLOAT64) {
      return hasTag(tag, JS_TAG.FLOAT64 + this.#types.range(type).last);
    }
    if (this.#decidedByTag(type)) return hasTag(tag);
    return [
      tee(scratch),
      ...hasTag(tag),
      when([get(scratch), ...unboxAddress(), ...this.#hasNumber(type)], [i32(0)], I32),
    ];
  }

  /** `[address or function] -> [i32]`, false for null. `scratch` is an i32 local. */
  address(type: number, scratch: number): Instr[] {
    if (this.#types.definition(type).kind === "func") {
      const { first, count } = this.#functions.slots(type);
      return [i32(first), op("i32.sub"), i32(count), op("i32.lt_u")];
    }
    return [tee(scratch), when([get(scratch), ...this.#hasNumber(type)], [i32(0)], I32)];
  }
}
