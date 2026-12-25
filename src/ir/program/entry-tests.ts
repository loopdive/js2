// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9050, #9450) Tests in front of a loop that decide which of its forms runs, and the box of a Number and its content. */
import type { AllocSiteRegistry } from "../analysis/alloc-registry.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";
import { irDynamic } from "../core/types.js";
import { JS_TAG_IDS } from "../runtime/js-tag-domain.js";
import { booleanOf, F64, I32 } from "./dynamic-value-types.js";

const NUMBER = JS_TAG_IDS.NumberF64;

export const unboxedNumber = (value: IrValueId, result: IrValueId): IrInstr => ({
  kind: "unbox",
  value,
  tagId: NUMBER,
  result,
  resultType: F64,
});

export function boxedNumber(value: IrValueId, result: IrValueId, allocations: AllocSiteRegistry): IrInstr {
  const toType = irDynamic(NUMBER);
  return { kind: "box", value, toType, result, resultType: toType, alloc: allocations.fresh("box", toType) };
}

/** They read variables and kinds and change nothing. */
export class EntryTests {
  readonly instrs: IrInstr[] = [];
  private readonly answers: IrValueId[] = [];

  constructor(protected readonly fresh: () => IrValueId) {}

  get isEmpty(): boolean {
    return this.answers.length === 0;
  }

  number(value: IrValueId): void {
    const result = this.answer();
    this.instrs.push({ kind: "tag.test", value, tagId: NUMBER, result, resultType: I32 });
  }

  /** Whether all of them hold, of which there is at least one. */
  all(): IrValueId {
    return this.answers.reduce((lhs, rhs) => {
      const result = this.fresh();
      this.instrs.push(booleanOf("i32.and", lhs, rhs, result));
      return result;
    });
  }

  protected answer(): IrValueId {
    const result = this.fresh();
    this.answers.push(result);
    return result;
  }
}
