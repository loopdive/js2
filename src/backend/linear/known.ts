// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { NO_OBJECT } from "../../wasm/model/neutral-instructions.js";
import type { DeclaredTypes } from "./declared-types.js";

/** What is known of a reference: it is not null; if it is not null, it is of `type`. */
export interface Known {
  readonly nonNull?: boolean;
  readonly type?: number;
}
/** Null is of every type. */
export const NULL: Known = { nonNull: false, type: NO_OBJECT };
/** Of a reference that there is not, everything holds. */
export const NOTHING_YET: Known = { nonNull: true, type: NO_OBJECT };

/** What holds for either of two references. */
export const joinKnown = (types: DeclaredTypes, a: Known, b: Known): Known => ({
  nonNull: !!a.nonNull && !!b.nonNull,
  type: commonType(types, a.type, b.type),
});

function commonType(types: DeclaredTypes, a: number | undefined, b: number | undefined): number | undefined {
  if (a === b || b === NO_OBJECT) return a;
  if (a === NO_OBJECT) return b;
  if (a === undefined || b === undefined || a < 0 || b < 0) return undefined;
  if (types.isSubtype(b, a)) return a;
  return commonType(types, types.parent(a), b);
}
