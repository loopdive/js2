// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Finds the definitions that fill a new object literal, also where code computes their values in between. */
import { FULL_DATA_DESCRIPTOR } from "../../../shared/contracts/descriptor-word.js";
import { escaped } from "../../../wasm/model/branch-targets.js";
import { isLocalAccess, someInstruction } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StackEffect } from "../../../wasm/physical/stack-effect.js";

/** What the code of a module tells the search about its instructions. */
export interface LiteralReader {
  readonly effect: (op: NeutralInstr) => StackEffect | undefined;
  /** Whether an instruction is the call that defines a data property: (object, key, value, descriptor word). */
  readonly defines: (op: NeutralInstr) => boolean;
  /** Whether an instruction only makes a value, so that a handler around it cannot run. */
  readonly inert: (op: NeutralInstr) => boolean;
  /** The text of the key that an instruction reads, where the compiler knows it. */
  readonly keyText: (key: NeutralInstr | undefined) => string | undefined;
}

/** One definition: `ops` from `from` computes what comes before its value, and from `value` to `end` the value. */
export interface FreshDefinition {
  readonly text: string;
  readonly key: NeutralInstr;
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

/** The definition whose object is pushed at `receiver`; no code of its value can reach the object. */
function definitionAt(
  ops: readonly NeutralInstr[],
  from: number,
  receiver: number,
  usable: (op: NeutralInstr) => boolean,
  { effect, defines, keyText }: LiteralReader,
): FreshDefinition | undefined {
  const key = ops[receiver + 1];
  const text = keyText(key);
  if (!key || text === undefined) return undefined;
  const value = receiver + 2;
  let height = 0;
  for (let at = value; at < ops.length; at++) {
    const op = ops[at]!;
    if (height === 1 && op.op === "f64.const" && ops[at + 1] && defines(ops[at + 1]!))
      return op.value === FULL_DATA_DESCRIPTOR
        ? { text, key, from, receiver, value, end: at, next: at + 2 }
        : undefined;
    const change = usable(op) ? effect(op) : undefined;
    if (!change || change[0] > height) return undefined;
    height += change[1] - change[0];
  }
  return undefined;
}

/**
 * The definitions that follow the allocation of an object literal, whose object `ops[start]` stores in a local. Nothing
 * between them can see the object: none of that code names the local or leaves the list, and where a handler of the
 * function could see it (`guarded`), none can throw. So the object can as well be made complete behind the last one.
 */
export function freshDefinitions(
  ops: readonly NeutralInstr[],
  start: number,
  guarded: boolean,
  reader: LiteralReader,
): FreshLiteral | undefined {
  const first = ops[start];
  if (first?.op !== "local.tee" && first?.op !== "local.set") return undefined;
  const definitions: FreshDefinition[] = [];
  const names = (op: NeutralInstr) => isLocalAccess(op) && op.index === first.index;
  const usable = (op: NeutralInstr) => (!guarded || reader.inert(op)) && !someInstruction([op], names);
  let from = first.op === "local.tee" ? start : start + 1;
  while (definitions.length < MAX_DEFINITIONS) {
    let receiver = from;
    if (from !== start) {
      while (receiver < ops.length && usable(ops[receiver]!)) receiver++;
      const object = ops[receiver];
      if (object?.op !== "local.get" || object.index !== first.index) break;
    }
    const next = definitionAt(ops, from, receiver, usable, reader);
    if (!next || definitions.some(({ text }) => text === next.text) || escaped(ops.slice(from, next.end))) break;
    definitions.push(next);
    from = next.next;
  }
  return definitions.length ? { owner: first.index, definitions, next: from } : undefined;
}
