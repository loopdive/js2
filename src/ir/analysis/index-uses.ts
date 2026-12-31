// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9925) Which conversions of a number to an i32 are only used where the branches around them say what the i32 is. */
import type { IrFunction, IrValueId } from "../core/nodes.js";
import { Kind } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";
import { Part } from "../packed/fixed-parts.js";
import { NONE, type PackedFunction } from "../packed/packed-function.js";
import { readingOf, usersIn } from "../packed/reading.js";
import type { Users } from "../packed/users.js";

export abstract class IndexUses {
  /** For each value, how many tests that hold at the visited place say that it is an index. */
  readonly #known: Uint16Array;
  readonly #isIndex: Uint8Array;

  protected readonly packed: PackedFunction;
  readonly #uses: Users;

  constructor(
    fn: IrFunction,
    protected readonly defs: Definitions,
  ) {
    this.packed = readingOf(fn);
    this.#uses = usersIn(fn);
    this.#known = new Uint16Array(defs.range);
    this.#isIndex = new Uint8Array(defs.range);
  }

  /** The values that are known to be an index where `condition` holds. */
  protected abstract knownWhere(condition: IrValueId): readonly IrValueId[];

  /** The use of `value` by `user` is a part of such a test. */
  protected abstract isPartOfTest(user: number, value: IrValueId): boolean;

  /** Whether `value` has no other users than those that `counts` lets through. */
  protected isOnlyUsedWhere(value: IrValueId, counts: (user: number) => boolean): boolean {
    return !this.#uses.isPassedOn[value] && this.#uses.users.of(value).every(counts);
  }

  /** (#9479) Whether what holds in the first arm of `branch` holds behind it as well, as the other way jumps away. */
  #holdsBehind(branch: number): boolean {
    const { packed } = this;
    if (packed.kindOf(branch) !== Kind["if.stmt"]) return false;
    const last = packed.lastOf(packed.bufferOf(branch, 1));
    return last !== NONE && packed.kindOf(last) === Kind["br.label"];
  }

  /** 1 for those of `conversions` that nothing else is done with. */
  among(conversions: readonly IrValueId[]): Uint8Array {
    const { packed } = this;
    const isIndex = this.#isIndex;
    if (conversions.length === 0) return isIndex;
    for (const conversion of conversions) isIndex[conversion] = 1;
    packed.forEachTerminatorUse((value) => (isIndex[value] = 0));
    for (let block = 0; block < packed.blockCount; block++) this.#visit(packed.blockFirst[block]!);
    return isIndex;
  }

  /** Takes the mark in `isIndex` from each value that something else is done with. */
  #visit(first: number): void {
    const { packed } = this;
    const behind: IrValueId[] = [];
    for (let instr = first; instr !== NONE; instr = packed.next[instr]!) {
      this.#unmarkOperands(instr);
      const known = packed.flagsOf(instr) & Part.isBranch ? this.knownWhere(packed.operandOf(instr, 0)) : [];
      const start = packed.buffers[instr]!;
      const end = start + packed.bufferCount[instr]!;
      for (let buffer = start; buffer < end; buffer++) {
        if (buffer === start) this.#count(known, 1);
        this.#visit(packed.firsts[buffer]!);
        if (buffer === start) this.#count(known, -1);
      }
      if (known.length === 0 || !this.#holdsBehind(instr)) continue;
      this.#count(known, 1);
      behind.push(...known);
    }
    this.#count(behind, -1);
  }

  #count(values: readonly IrValueId[], by: number): void {
    for (const value of values) this.#known[value]! += by;
  }

  #unmarkOperands(instr: number): void {
    const { packed } = this;
    const start = packed.uses[instr]!;
    const end = start + packed.useCount[instr]!;
    const isSelect = packed.kindOf(instr) === Kind.select;
    for (let use = start; use < end; use++) {
      const value = packed.operands[use]! as IrValueId;
      const isChosen = isSelect && use === start + 1 && this.#isIndex[value];
      if (isChosen && this.knownWhere(packed.operandOf(instr, 0)).includes(value)) continue;
      if (this.#isIndex[value] && !this.#known[value] && !this.isPartOfTest(instr, value)) this.#isIndex[value] = 0;
    }
  }
}
