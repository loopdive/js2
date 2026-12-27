// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) What a file's code may ask the system for. A file that nobody allowed anything can only compute. */
import type { Operation } from "./crossing.js";

export const PERMISSIONS = ["read", "write", "time"] as const;
export type Permission = (typeof PERMISSIONS)[number];

/** By the path of each file. */
export type Grants = Readonly<Record<string, readonly Permission[]>>;

export const NEEDS: Readonly<Record<Operation, Permission>> = {
  list: "read",
  read: "read",
  write: "write",
  now: "time",
};

/** For the sentence "… may not …". */
export const describe = (operation: Operation, args: readonly unknown[]): string =>
  ({ list: "list the files", read: `read ${args[0]}`, write: `write ${args[0]}`, now: "ask for the time" })[operation];

export const isGranted = (grants: Grants, path: string, permission: Permission): boolean =>
  Object.hasOwn(grants, path) && grants[path]!.includes(permission);
