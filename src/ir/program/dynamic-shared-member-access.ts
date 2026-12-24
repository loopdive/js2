// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8863) The functions a program's member accesses with a computed key share: the read, and the write whose failure
 * strict code throws or sloppy code ignores. Which property a computed key names, and what its receiver answers for it,
 * is decided over every kind both may hold, which is too long to write at every site. A site calls the access's helper
 * symbol, and the program holds one function per access its sites make, whose body `dynamic-member-access.ts` writes.
 */
import { sharedFunctionFamily } from "./shared-function-family.js";

const WRITE = ["receiver", "key", "value"];

export const SHARED_MEMBER_ACCESS = sharedFunctionFamily("member", {
  get: ["receiver", "key"],
  set_throw: WRITE,
  set_ignore: WRITE,
});
