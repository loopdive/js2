// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9617) What the references are that a program begins with: those in its memory and in its globals.

import type { ValType } from "../../wasm/model/instructions.js";
import { SMALL_INTEGER } from "../../wasm/model/neutral-instructions.js";
import type { RecordRole } from "../../wasm/model/record-roles.js";
import { isPacked, isScalar } from "../../wasm/physical/numeric-signatures.js";
import { JS_TAG } from "../../shared/contracts/quickjs-layout.js";
import type { DeclaredTypes } from "./declared-types.js";
import type { FunctionTable } from "./function-table.js";
import { blockBehind, HeapBlocks, objectIn } from "./heap-blocks.js";
import { type Known, NULL } from "./known.js";
import type { Places } from "./places.js";
import { expose, type PlaceFacts } from "./program-facts.js";
import type { Layouts } from "./record-layout.js";
import { holdsAddress } from "./value-code.js";

export interface Shapes {
  readonly types: DeclaredTypes;
  readonly layouts: Layouts;
  readonly functions: FunctionTable;
  readonly places: Places;
}
const isReference = (type: ValType): boolean => !isScalar(type) && !isPacked(type);

export class HeldReferences {
  readonly #shapes: Shapes;
  readonly #blocks: HeapBlocks;
  readonly #memory: DataView;
  readonly #facts: PlaceFacts;

  constructor(shapes: Shapes, image: Uint8Array, facts: PlaceFacts) {
    this.#shapes = shapes;
    this.#blocks = new HeapBlocks(shapes.types, shapes.layouts);
    this.#memory = new DataView(image.buffer, image.byteOffset, image.byteLength);
    this.#facts = facts;
  }

  /** The objects from the block at `start` to the end of the memory. */
  inObjects(start: number): void {
    const { places } = this.#shapes;
    for (let at = start; at < this.#memory.byteLength; ) {
      const object = this.#blocks.object(this.#memory, objectIn(at));
      for (const { type, field, at, storage } of this.#blocks.slots(object, isReference)) {
        const value =
          storage === "identity"
            ? BigInt(this.#memory.getUint32(at, true))
            : storage === "i64"
              ? this.#memory.getBigInt64(at, true)
              : this.#memory.getInt32(at, true);
        const known = this.#known(type, value);
        if (field !== undefined) this.#facts.write(places.field(object.type, field), type, known);
      }
      at = blockBehind(object);
    }
  }
  /** The runtime empties a cache whenever it gives memory back. */
  inCaches(): void {
    const { types, places } = this.#shapes;
    for (const cache of types.objects().filter((type) => types.role(type) === "cache")) {
      const definition = types.definition(cache);
      if (definition.kind === "struct")
        definition.fields.forEach(({ type }, field) => this.#facts.write(places.field(cache, field), type, NULL));
    }
  }
  inGlobal(index: number, type: ValType, value: number | bigint): void {
    if (isReference(type)) this.#facts.write(this.#shapes.places.global(index), type, this.#known(type, value));
  }

  /** A function that is held can be called. */
  #known(type: ValType, value: number | bigint): Known {
    const { types, functions, places } = this.#shapes;
    if (typeof value === "bigint") return this.#ofValue(value);
    if (value === 0) return NULL;
    if (types.isReference(type)) return this.#ofAddress(value);
    const held = functions.at(value);
    expose({ facts: this.#facts, places }, held.index, types.signature(held.type));
    return { nonNull: true, type: held.type };
  }
  #ofAddress(address: number): Known {
    return { nonNull: true, type: this.#blocks.type(this.#memory, address) };
  }
  #ofValue(value: bigint): Known {
    const { encoding } = this.#shapes.types;
    if (value === encoding.nil) return NULL;
    if (holdsAddress(encoding, value)) return this.#ofAddress(Number(BigInt.asUintN(32, value)));
    switch (Number(value >> 32n)) {
      case JS_TAG.INT:
        return { nonNull: true, type: SMALL_INTEGER };
      case JS_TAG.BOOL:
        return this.#ofRole("boolean");
      case JS_TAG.UNDEFINED:
        return this.#ofRole("undefined");
      default:
        return this.#ofRole("number");
    }
  }
  /** The value does not say which of several types with the role it has. */
  #ofRole(role: RecordRole): Known {
    const { types } = this.#shapes;
    const [type, ...others] = types.objects().filter((each) => types.role(each) === role);
    const isOnly = type !== undefined && others.every((other) => types.isSubtype(other, type));
    return { nonNull: true, type: isOnly ? type : undefined };
  }
}
