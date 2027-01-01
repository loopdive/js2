// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10720) A growing array (`proven-array-forms.ts`) of numbers that are mostly int32s: its vector has the int32s, and
 * `NO_WORD` for every other element. A number that is no int32 is then under the same index in the far vector, which
 * exists only after the first of them; an index that this one does not have, or has a hole under, is a hole.
 *
 * So whatever makes a hole in the first vector makes one in the far vector too, if there is any.
 */
import { NO_WORD } from "../../shared/contracts/f64-value-markers.js";
import type { IrFunctionBuilder } from "../builder.js";
import { IN_BOUNDS, type IrValueId } from "../core/nodes.js";
import {
  type ArrayElements,
  clearElements,
  exactWord,
  isWord,
  optionalNumbers,
  setElement,
  storeElement,
} from "./proven-array-elements.js";
import { GrowingArray, when } from "./proven-array-forms.js";
import { word } from "./proven-array-keys.js";
import { F64, FAR_NUMBERS, FAR_SLOT, I32 } from "./sealed-shapes.js";

export class WordArray extends GrowingArray {
  readonly #farElements: ArrayElements;

  constructor(builder: IrFunctionBuilder, array: IrValueId, elements: ArrayElements) {
    super(builder, array, elements, false);
    this.#farElements = optionalNumbers(builder);
  }

  protected override get(index: IrValueId): IrValueId {
    const { builder, elements } = this;
    const own = builder.emitVecGet(this.vector, index, I32, IN_BOUNDS);
    return builder.emitIfElseValue(
      isWord(builder, own),
      () => elements.loaded(own),
      () => builder.emitIfElseValue(this.#hasFar(), () => this.#getFar(index), elements.hole, F64),
      F64,
      "else",
    );
  }

  #getFar(index: IrValueId): IrValueId {
    const { builder, elements } = this;
    const far = this.#far();
    const isBelow = builder.emitBinary("i32.lt_u", index, builder.emitVecLenI32(far), I32);
    return builder.emitIfElseValue(isBelow, () => builder.emitVecGet(far, index, F64, IN_BOUNDS), elements.hole, F64);
  }

  #far = (): IrValueId => this.builder.emitClassGet(this.array, FAR_SLOT, FAR_NUMBERS.type);

  #hasFar(): IrValueId {
    return this.builder.emitUnary("i32.eqz", this.builder.emitRefIsNull(this.#far()), I32);
  }

  /** `store` for a content that is an int32. For any other it is `NO_WORD`, and the content goes into the far vector. */
  #storeWord(index: IrValueId, content: IrValueId, store: (word: IrValueId) => void): void {
    const { builder } = this;
    const { word: own, isExact } = exactWord(builder, content);
    const elsewhere = () => {
      this.#putFar(index, content);
      store(word(builder, NO_WORD));
    };
    when(builder, isExact, () => store(own), elsewhere, "else");
  }

  #putFar(index: IrValueId, content: IrValueId): void {
    const { builder, elements } = this;
    const isNew = builder.emitBinary("i32.gt_u", builder.emitRefIsNull(this.#far()), elements.isHole(content), I32);
    when(builder, isNew, () =>
      builder.emitClassSet(this.array, FAR_SLOT, builder.emitVecNewFixed([], F64, FAR_NUMBERS.type)),
    );
    when(builder, this.#hasFar(), () => setElement(builder, this.#farElements, this.#far(), index, content));
  }

  protected override set(index: IrValueId, content: IrValueId): void {
    const { builder, vector } = this;
    this.#storeWord(index, content, (own) => builder.emitVecSet(vector, index, own, IN_BOUNDS));
  }

  protected override put(index: IrValueId, content: IrValueId): void {
    const { builder, vector } = this;
    this.#storeWord(index, content, (own) => storeElement(builder, WORDS, vector, index, own));
  }

  protected override clear(start: IrValueId, end: IrValueId): void {
    const { builder } = this;
    super.clear(start, end);
    const clearFar = () => {
      const far = this.#far();
      const length = builder.emitVecLenI32(far);
      const isAbove = builder.emitBinary("i32.gt_u", length, start, I32);
      when(builder, isAbove, () => clearElements(builder, this.#farElements, far, start, length));
    };
    when(builder, this.#hasFar(), clearFar);
  }

  protected override lacksElements(isLonger: IrValueId): IrValueId {
    return this.builder.emitBinary("i32.or", isLonger, this.#hasFar(), I32);
  }
}

/** For a store of the int32 itself. */
const WORDS: Pick<ArrayElements, "type" | "stored"> = { type: I32, stored: (own) => own };
