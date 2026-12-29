// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Finds the definitions that fill a new object literal, also where code computes their values in between. */
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { escapes } from "../../../wasm/physical/packed-escapes.js";
import type { PackedCode } from "../../../wasm/physical/packed-code.js";
import type { StackEffect } from "../../../wasm/physical/stack-effect.js";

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

/** Whether `row` is the descriptor word of an ordinary data property. */
export const isFullDescriptor = (code: PackedCode, row: number): boolean =>
  code.is(row, "f64.const") && code.operand(row, 0) === FULL_DATA_DESCRIPTOR;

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
    if (height === 1 && row + 1 < end && code.is(row, "f64.const") && defines(row + 1))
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
  limit: number,
): FreshLiteral | undefined {
  const { code } = reader;
  const isKept = start < end && code.is(start, "local.tee");
  if (!isKept && !(start < end && code.is(start, "local.set"))) return undefined;
  const owner = code.word(start, 0);
  const names = (row: number) => code.isLocalAccess(row) && code.word(row, 0) === owner;
  const usable = (row: number) =>
    (!guarded || reader.inert(row)) && !names(row) && !code.nestedIn(row).some((list) => code.some(list, names));
  const definitions: FreshDefinition[] = [];
  let keys: Set<string> | undefined;
  let from = isKept ? start : start + 1;
  while (definitions.length < limit) {
    let receiver = from;
    if (from !== start) {
      while (receiver < end && usable(receiver)) receiver++;
      if (receiver === end || !code.is(receiver, "local.get", owner)) break;
    }
    const next = definitionAt(reader, from, receiver, end, usable);
    if (!next) break;
    // Only index long prefixes, where repeated scans for a duplicate become quadratic.
    if (definitions.length === 32) keys = new Set(definitions.map(({ text }) => text));
    if (keys ? keys.has(next.text) : definitions.some(({ text }) => text === next.text)) break;
    if (escapes(code, from, next.end)) break;
    keys?.add(next.text);
    definitions.push(next);
    from = next.next;
  }
  return definitions.length ? { owner, definitions, next: from } : undefined;
}
