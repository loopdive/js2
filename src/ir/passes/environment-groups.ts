// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { strongComponents } from "../../shared/contracts/strong-components.js";
import type { IrUnitId } from "../identity.js";
import type { IrValueId } from "../nodes.js";
import { signatureKey } from "../program/abi-signatures.js";
import type { LocalFunction } from "./closure-uses.js";

/** Bound the total number of fields contributed by each group. */
const MAX_FIELDS = 128;

type Members = Map<string, LocalFunction[]>;

function add(groups: Members, member: LocalFunction, lifetime: string | IrValueId | readonly IrValueId[]): void {
  const key = JSON.stringify([signatureKey(member.make.signature), lifetime]);
  const group = groups.get(key);
  if (group) group.push(member);
  else groups.set(key, [member]);
}

/** A lifted body names its layout even when it reads only a few of the fields. */
function boundedGroups(groups: Members): LocalFunction[][] {
  const ready: LocalFunction[][] = [];
  for (const group of groups.values()) {
    let members: LocalFunction[] = [];
    let fields = 0;
    for (const member of group) {
      if (fields + member.make.captures.length > MAX_FIELDS) {
        if (members.length > 1) ready.push(members);
        members = [];
        fields = 0;
      }
      fields += member.make.captures.length;
      members.push(member);
    }
    if (members.length > 1) ready.push(members);
  }
  return ready;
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
  const groups: Members = new Map();
  const candidates: LocalFunction[] = [];
  for (const component of strongComponents(locals.values(), edges)) {
    for (const member of component) {
      if (!member.privateCalls || member.make.captures.length > MAX_FIELDS) continue;
      if (component.length === 1 && member.make.captures.length) candidates.push(member);
      add(groups, member, component.length > 1 ? component[0]!.cell : member.make.captures);
    }
  }
  // Prefer existing exact matches. Only unmatched declarations need the wider proof.
  const ready = boundedGroups(groups);
  const used = new Set(ready.flat());
  const rest = candidates.filter((member) => !used.has(member));
  if (rest.length < 2) return ready;
  const roots = escapingRetainers(locals);
  const retained: Members = new Map();
  for (const member of rest) {
    const key = roots.get(member.body.unitId);
    if (key !== undefined && key >= 0n) add(retained, member, key.toString(16));
  }
  return ready.concat(boundedGroups(retained));
}
