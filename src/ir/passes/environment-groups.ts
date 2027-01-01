// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { strongComponents } from "../../shared/contracts/strong-components.js";
import type { IrUnitId } from "../identity.js";
import type { IrValueId } from "../nodes.js";
import { signatureKey } from "../program/abi-signatures.js";
import type { LocalFunction } from "./closure-uses.js";

/** Bound the total number of fields contributed by each group. */
const MAX_FIELDS = 128;

/** Pack compatible declarations without splitting a group from the first pass.
 * Each lifted body names the entire layout, even if it reads only a few fields. */
class Groups {
  readonly batches: LocalFunction[][] = [];
  readonly #open = new Map<string, { members: LocalFunction[]; fields: number }>();

  add(group: LocalFunction[], lifetime: string | IrValueId | readonly IrValueId[]): void {
    const key = JSON.stringify([signatureKey(group[0]!.make.signature), lifetime]);
    const fields = group.reduce((n, member) => n + member.make.captures.length, 0);
    const open = this.#open.get(key);
    if (open && open.fields + fields <= MAX_FIELDS) {
      open.members.push(...group);
      open.fields += fields;
    } else {
      this.#open.set(key, { members: group, fields });
      this.batches.push(group);
    }
  }
}

/** Collapse cycles of private declarations first. Each bit identifies a closure
 * that can escape this activation. A private function only keeps its own
 * captures alive while one of its holders survives. A bounded mask makes
 * the union exact, including overlapping paths, with bounded space per node.
 * Overflow disables just the proofs that depend on the unrepresented holder. */
function escapingRetainers(locals: Map<IrValueId, LocalFunction>) {
  const privateBodies = new Map<IrUnitId, LocalFunction>();
  for (const member of locals.values()) if (member.privateCalls) privateBodies.set(member.body.unitId, member);
  const edges = (member: LocalFunction) => Array.from(member.retainedBy).flatMap((id) => privateBodies.get(id) ?? []);
  const masks = new Map<IrUnitId, bigint>();
  let next = 0;
  for (const component of strongComponents(privateBodies.values(), edges)) {
    for (const member of component) masks.set(member.body.unitId, 0n);
    let mask = 0n;
    for (const member of component) {
      for (const id of member.retainedBy) {
        let held = masks.get(id);
        if (held === undefined) {
          held = next < 1024 && !privateBodies.has(id) ? 1n << BigInt(next++) : -1n;
          masks.set(id, held);
        }
        mask |= held;
      }
    }
    for (const member of component) masks.set(member.body.unitId, mask);
  }
  return masks;
}

export function groupsOf(locals: Map<IrValueId, LocalFunction>): LocalFunction[][] {
  const edges = ({ make }: LocalFunction) => make.captures.flatMap((value) => locals.get(value) ?? []);
  const exact = new Groups();
  const related = new Groups();
  for (const component of strongComponents(locals.values(), edges)) {
    for (const member of component) {
      if (!member.privateCalls || member.make.captures.length > MAX_FIELDS) continue;
      if (component.length > 1) related.add([member], component[0]!.cell);
      else exact.add([member], member.make.captures);
    }
  }
  if (exact.batches.length + related.batches.length < 2)
    return [...exact.batches, ...related.batches].filter((group) => group.length > 1);
  // Fill the existing nonrecursive matches first. A large cycle must not
  // displace two unrelated declarations that could already share a layout.
  const roots = escapingRetainers(locals);
  const retained = new Groups();
  const join = (group: LocalFunction[]) => {
    const first = group[0]!;
    const key = roots.get(first.body.unitId) ?? -1n;
    // Keep an exact group intact even when different holders retain its
    // members. Only join a second group with one fully known lifetime.
    if (key >= 0n && first.make.captures.length && group.every((m) => roots.get(m.body.unitId) === key))
      retained.add(group, key.toString(16));
    else if (group.length > 1) retained.batches.push(group);
  };
  for (const group of exact.batches) {
    if (group.length > 1) related.batches.push(group);
    else join(group);
  }
  for (const group of related.batches) join(group);
  return retained.batches.filter((group) => group.length > 1);
}
