// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10777) What a run has at a member access: its receiver and its key as values, the object in which the lookup of
// the key ends, and what a read of it gives.
import type { Access } from "../../../src/ir/analysis/object-flow/source-index.ts";
import { spelledKey } from "../../../src/ir/classes/general-uses.ts";
import type { ts } from "../../../src/ts-api.ts";
import { CODE, plainRead } from "../run-lookup.mts";
import { type Held, isNullish, type Realm, type Seen, UNSEEN, UNTOLD } from "./probes.mts";

/**
 * Whether a lookup that starts at the value comes by the object. Asked of a value whose lookup has ended above all
 * that it looks in, so that none of them is a proxy.
 */
export const isOnPath = (realm: Realm, one: unknown, value: unknown): boolean =>
  value === one || Object.prototype.isPrototypeOf.call(one, realm.toObject(value));

/**
 * The receiver of a member access and, where the key is computed, the key: `see` gets both. `about`: what a line of the
 * result names, where not the receiver.
 */
export function atMember(
  realm: Realm,
  node: Access,
  see: (receiver: unknown, key: string) => Seen,
  about: ts.Node = node.expression,
): Held {
  if (!realm.sees(node.expression)) return UNSEEN;
  const spelled = spelledKey(node);
  if (spelled !== undefined) return [{ at: node.expression, about, see: (receiver) => see(receiver, spelled) }];
  const key = (node as ts.ElementAccessExpression).argumentExpression;
  if (!realm.sees(key)) return UNSEEN;
  // Any other key than a text or a number becomes a name by code that would run a second time here.
  const withKey = (name: unknown, receiver: unknown): Seen =>
    typeof name === "string" || typeof name === "number" ? see(receiver, String(name)) : UNTOLD;
  return [{ at: key, first: node.expression, about, see: withKey }];
}

/**
 * What a read of the member gives, taken from its receiver: the text has no place for a call around a member that is
 * called or stored into. A value shows nothing where the read throws, where only the class can look at a private
 * name, and where code gives what is read, which would run a second time here.
 */
export const atRead = (realm: Realm, node: Access, see: (value: unknown) => Seen, about?: ts.Node): Held =>
  atMember(
    realm,
    node,
    (receiver, key) => {
      if (isNullish(receiver) || key.startsWith("#")) return UNTOLD;
      const read = plainRead(realm.toObject(receiver), key);
      return read === CODE ? UNTOLD : see(read);
    },
    about,
  );
