// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Finds the definitions that fill a new object literal, also where code computes their values in between. */
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { leaves } from "../../../wasm/model/branch-targets.js";
import type { PackedCode } from "../../../wasm/physical/packed-code.js";
import { isLocalAccess } from "../../../wasm/physical/shared-locals.js";
import type { StackEffect } from "./operand-start.js";

/** What the code of a module tells the search about its rows. */
export interface LiteralReader {
  readonly code: PackedCode;
  readonly effect: (row: number) => StackEffect | undefined;
  /** Whether a row is the call that defines a data property: (object, key, value, descriptor word). */
  readonly defines: (row: number) => boolean;
  /** Whether a row only makes a value, so that a handler around it cannot run. */
  readonly inert: (row: number) => boolean;
  /** The text of the key that a row reads, where the compiler knows it. */
  readonly keyText: (row: number) => string | undefined;
}

/** One definition: the rows from `from` compute what comes before its value, and those from `value` to `end` the value. */
export interface FreshDefinition {
  readonly text: string;
  /** The row that pushes the key. */
  readonly key: number;
  readonly from: number;
  /** Where the code before the definition ends: there the object and its key are pushed. */
  readonly receiver: number;
  readonly value: number;
  /** Where the value is complete: the descriptor word and the call follow. */
  readonly end: number;
  /** Where the code behind the definition begins. */
  readonly next: number;
}

/** What fills a new object that is in the local `owner`. */
export interface FreshLiteral {
  readonly owner: number;
  readonly definitions: readonly FreshDefinition[];
  /** Where the code behind the last definition begins. */
  readonly next: number;
}

/** Bounds the size of the code that makes one table. */
export const MAX_DEFINITIONS = 32;

const DESCRIPTOR = "f64.const";
/** Whether `row` is the descriptor word of an ordinary data property. */
export const isFullDescriptor = (code: PackedCode, row: number): boolean =>
  code.is(row, DESCRIPTOR) && code.operand(row, 0) === FULL_DATA_DESCRIPTOR;

/** Whether control can leave the rows from `from` to `to` other than behind the last one, or by an exception. */
function escapes(code: PackedCode, from: number, to: number, depth = 0, seen = new Map<number, number>()): boolean {
  for (let row = from; row < to; row++) {
    if (leaves(code.shallow(row), depth)) return true;
    for (const list of code.nestedIn(row)) {
      if ((seen.get(list) ?? Infinity) <= depth) continue;
      seen.set(list, depth);
      if (escapes(code, code.start(list), code.end(list), depth + 1, seen)) return true;
    }
  }
  return false;
}

/** The definition whose object is pushed at `receiver`; no code of its value can reach the object. */
function definitionAt(
  { code, effect, defines, keyText }: LiteralReader,
  from: number,
  receiver: number,
  end: number,
  usable: (row: number) => boolean,
): FreshDefinition | undefined {
  const key = receiver + 1;
  const text = key < end ? keyText(key) : undefined;
  if (text === undefined) return undefined;
  const value = receiver + 2;
  let height = 0;
  for (let row = value; row < end; row++) {
    if (height === 1 && row + 1 < end && code.is(row, DESCRIPTOR) && defines(row + 1))
      return isFullDescriptor(code, row) ? { text, key, from, receiver, value, end: row, next: row + 2 } : undefined;
    const change = usable(row) ? effect(row) : undefined;
    if (!change || change[0] > height) return undefined;
    height += change[1] - change[0];
  }
  return undefined;
}

/**
 * The definitions that follow the allocation of an object literal, whose object the row `start` stores in a local, up
 * to the row `end`. Nothing between them can see the object: none of that code names the local or leaves the list, and
 * where a handler of the function could see it (`guarded`), none can throw. So the object can as well be made complete
 * behind the last one.
 */
export function freshDefinitions(
  reader: LiteralReader,
  start: number,
  end: number,
  guarded: boolean,
): FreshLiteral | undefined {
  const { code } = reader;
  const isKept = start < end && code.is(start, "local.tee");
  if (!isKept && !(start < end && code.is(start, "local.set"))) return undefined;
  const owner = code.word(start, 0);
  const names = (row: number) => isLocalAccess(code.op[row]!) && code.first[row] === owner;
  const usable = (row: number) =>
    (!guarded || reader.inert(row)) && !names(row) && !code.nestedIn(row).some((list) => code.some(list, names));
  const definitions: FreshDefinition[] = [];
  let from = isKept ? start : start + 1;
  while (definitions.length < MAX_DEFINITIONS) {
    let receiver = from;
    if (from !== start) {
      while (receiver < end && usable(receiver)) receiver++;
      if (receiver === end || !code.is(receiver, "local.get", owner)) break;
    }
    const next = definitionAt(reader, from, receiver, end, usable);
    if (!next || definitions.some(({ text }) => text === next.text) || escapes(code, from, next.end)) break;
    definitions.push(next);
    from = next.next;
  }
  return definitions.length ? { owner, definitions, next: from } : undefined;
}
