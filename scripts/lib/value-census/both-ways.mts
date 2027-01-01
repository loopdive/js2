// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) How a part of today's facts is held against what the answers imply for it: at every node where either has
// a statement, and field by field where both have one.
import type { SealedCallable } from "../../../src/ir/classes/sealed-callables.ts";
import type { SealedConstructor } from "../../../src/ir/classes/sealed-constructors.ts";
import type { ts } from "../../../src/ts-api.ts";
import { shortText } from "./places.mts";
import { COMPARED, type ComparedOf } from "./stated-facts.mts";

/** Notes what differs at a node. */
export type Differs = (node: ts.Node, what: string) => void;

/** Maps by their entries, lists as sets, and all else as it is: a struct, a body and a node are each one object. */
export function alike(one: unknown, other: unknown): boolean {
  if (one instanceof Map && other instanceof Map)
    return one.size === other.size && [...one].every(([key, value]) => other.has(key) && alike(value, other.get(key)));
  if (!Array.isArray(one) || !Array.isArray(other)) return one === other;
  return one.length === other.length && one.every((each) => other.some((held) => alike(each, held)));
}

function shown(value: unknown): string {
  if (value instanceof Map) return `{${[...value].map(([key, each]) => `${shown(key)}: ${shown(each)}`).join(", ")}}`;
  if (Array.isArray(value)) return `[${value.map(shown).join(", ")}]`;
  if (typeof value !== "object" || value === null) return String(value);
  if ("layout" in value) return (value as SealedConstructor).layout.name;
  const code = "fn" in value ? (value as SealedCallable).fn : (value as ts.Node);
  return shortText(code.getText()).slice(0, 40);
}

/**
 * Holds what the facts state at nodes against what the answers imply there and at every other node of the code:
 * a statement on one side alone differs, and so does each of `differences` where both have one.
 */
export function bothWays<Node extends ts.Node, Stated, Implied>(
  differs: Differs,
  part: string,
  nodes: readonly Node[],
  stated: ReadonlyMap<ts.Node, Stated>,
  implied: (node: Node) => Implied | undefined,
  differences: (stated: Stated, implied: Implied, node: Node) => readonly string[],
): void {
  for (const node of new Set([...nodes, ...(stated.keys() as Iterable<Node>)])) {
    const [said, meant] = [stated.get(node), implied(node)];
    if (said === undefined && meant === undefined) continue;
    if (said === undefined) differs(node, `${part}: the answers imply a statement, and the facts have none`);
    else if (meant === undefined) differs(node, `${part}: the facts have a statement that the answers do not imply`);
    else for (const difference of differences(said, meant, node)) differs(node, `${part}: ${difference}`);
  }
}

/**
 * The compared fields of a statement that the answers imply otherwise, each with both sides. `fields`: one of
 * `FIELDS`, so that what is implied has every field that is compared, and a field without an answer has its reason.
 */
export function differing<List extends Readonly<Record<string, string>>>(
  fields: List,
  stated: Readonly<Partial<Record<keyof List, unknown>>>,
  implied: Readonly<Record<ComparedOf<List>, unknown>>,
): string[] {
  const compared = Object.keys(fields).filter((name) => fields[name] === COMPARED) as ComparedOf<List>[];
  return compared
    .filter((name) => !alike(stated[name], implied[name]))
    .map(
      (name) => `${String(name)} is ${shown(stated[name])} in the facts, and ${shown(implied[name])} by the answers`,
    );
}
