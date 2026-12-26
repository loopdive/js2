// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8863) The functions a program's member accesses with a computed key share: the read, the write whose failure strict
 * code throws or sloppy code ignores, and (#9170) `super[key]`'s, whose receiver is not the object looked up and whose
 * write answers whether it succeeded. Which property a computed key names, and what its receiver answers for it, is
 * decided over every kind both may hold, which is too long to write at every site. A site calls the access's helper
 * symbol, and the program holds one function per access its sites make, whose body `dynamic-member-access.ts` writes.
 */
import { BOOLEAN, CARRIER } from "./dynamic-value-types.js";
import { sharedFunctionFamily } from "./shared-function-family.js";

const WRITE = ["receiver", "key", "value"];
const PARAMETERS = {
  get: ["receiver", "key"],
  set_throw: WRITE,
  set_ignore: WRITE,
  get_from: ["object", "key", "receiver"],
  set_from: ["object", "key", "value", "receiver"],
} as const;

export type SharedMemberAccess = keyof typeof PARAMETERS;

export const SHARED_MEMBER_ACCESS = sharedFunctionFamily("member", PARAMETERS, (access) =>
  access === "set_from" ? BOOLEAN : CARRIER,
);

/** (#9768) The writes to a constant key off a receiver that is no ordinary object (`dynamic-member-writes.ts`). */
export const SHARED_NAMED_WRITE = sharedFunctionFamily("named_write", { throw: WRITE, ignore: WRITE });
