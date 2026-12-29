// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { VALUE_BRIDGE_PREFIX } from "./value-bridge-abi.js";
import { DOM_CALLS as generated } from "./direct-dom.generated.js";

// The first word at cursor is the offset of the next free frame. The linear
// heap starts after this area. A synchronous callback gets a disjoint frame.
export const DOM_BUFFER = {
  memory: VALUE_BRIDGE_PREFIX + "dom_commands",
  cursor: 16,
  start: 32,
  stride: 256,
  end: 16416,
  create: 1,
  set: 2,
  text: 3,
  setIndex: 4,
  textIndex: 5,
} as const;
export type DynamicWrite = {
  /** A positive or negated one-based condition number, zero for unconditional. */
  guard: number;
  key?: string;
  value: string;
  /** Append the induction variable in decimal. */
  index: boolean;
};
export interface DynamicDom {
  buffered: boolean;
  bits: number;
  /** Only a closed counted loop with no dependent calls can span iterations. */
  loop?: { first: number; last: number };
  writes: readonly DynamicWrite[];
}

/** A sequence in which neither the element nor a host string can escape to the program. */
export type DomAction =
  | { member: "setAttribute"; args: [string, string] }
  | { member: "textContent"; append: boolean; args: [string] };
export interface DirectDom {
  readonly batching: boolean;
  readonly dynamic?: DynamicDom;
  readonly tag: string;
  /** Exact trip count of a loop whose entire body is a single write-only creation. */
  readonly repeat?: number;
  /** Another fresh node, consumed only by the parent's appendChild. */
  readonly children?: { readonly tag: string; readonly count: number };
  readonly writes: readonly DomAction[];
  /** Return the UTF-16 length, with -1 for a missing attribute. */
  readonly read?: string;
}

export const DOM_LITERALS = "string_constants";
export const DIRECT_DOM = {
  capabilityId: "direct-dom",
  providerId: "embedder",
  module: "env",
} as const;

export const DOM_CALLS = {
  ...generated,
  Document_flush: { params: ["i32", "i32", "externref"], results: ["externref"] },
  DOM_indexText: { params: ["externref", "i32"], results: ["externref"] },
} as const;

// Only eliminate the intermediate receiver when the entire sequence fits a
// generated binding. Keep string concatenation and nullable length in Wasm.
export function combinedCreate({
  writes,
  read,
  children,
  batching,
  dynamic,
}: DirectDom): keyof typeof DOM_CALLS | undefined {
  if (!batching || children || dynamic) return;
  const first = writes[0];
  if (read === undefined && writes.length === 1 && first?.member === "textContent" && !first.append)
    return "Document_createWithText";
  if (!writes.every((w) => w.member === "setAttribute")) return;
  const key = "Document_createAttributes" + writes.length + (read === undefined ? "" : "_getAttribute");
  if (Object.hasOwn(DOM_CALLS, key)) return key as keyof typeof DOM_CALLS;
}
