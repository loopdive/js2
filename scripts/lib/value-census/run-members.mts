// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What a claim of the answers is held against a run with, and what the run has at a member access: its
// receiver and its key as values, and the object in which the lookup of the key ends.
import type { KnownTypes } from "../../../src/ir/analysis/object-flow/known-types.ts";
import type { Known } from "../../../src/ir/analysis/object-flow/known.ts";
import type { Access } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { spelledKey } from "../../../src/ir/classes/general-uses.ts";
import type { ts } from "../../../src/ts-api.ts";
import type { Answers } from "./answers.mts";
import type { Births } from "./births.mts";
import type { Instances } from "./instances.mts";
import { type Probe, type Realm, type Seen, UNTOLD } from "./probes.mts";

export interface Checking {
  readonly known: KnownTypes;
  readonly answers: Answers;
  readonly births: Births;
  readonly realm: Realm;
  readonly instances: Instances;
}

/** What a value says where the analysis has none that gets there. */
export const RUNS = "runs, and the analysis has no value that gets there";
export const reaches = (...values: readonly Known[]): boolean => values.every(({ types }) => types.size > 0);

/** Where a lookup of a key ends, and what the object has there. */
export interface Looked {
  readonly holder: object;
  readonly isOwn: boolean;
  readonly has: PropertyDescriptor;
}

/** Undefined where no object that the value looks in has the key. */
export function lookedUp(realm: Realm, value: unknown, key: string): Looked | undefined {
  const first = realm.toObject(value);
  for (let holder: object | null = first; holder; holder = Object.getPrototypeOf(holder)) {
    const has = Object.getOwnPropertyDescriptor(holder, key);
    if (has) return { holder, isOwn: holder === first, has };
  }
  return undefined;
}

/** Whether a lookup that starts at the value comes by the object. */
export const isOnPath = (realm: Realm, one: unknown, value: unknown): boolean =>
  value === one || Object.prototype.isPrototypeOf.call(one, realm.toObject(value));

/** The receiver of a member access and, where the key is computed, the key: `see` gets both. */
export function atMember(realm: Realm, node: Access, see: (receiver: unknown, key: string) => Seen): readonly Probe[] {
  if (!realm.sees(node.expression)) return [];
  const spelled = spelledKey(node);
  if (spelled !== undefined) return [{ at: node.expression, see: (receiver) => see(receiver, spelled) }];
  const key = (node as ts.ElementAccessExpression).argumentExpression;
  if (!realm.sees(key)) return [];
  // Any other key than a text or a number becomes a name by code that would run a second time here.
  const withKey = (name: unknown, receiver: unknown): Seen =>
    typeof name === "string" || typeof name === "number" ? see(receiver, String(name)) : UNTOLD;
  return [{ at: key, first: node.expression, about: node.expression, see: withKey }];
}
