// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * A built-in function as the realm catalog (`native-realm-catalog.ts`) and its family tables (`promise-members.ts`,
 * `intl-services.ts`) spell it: its property name, `length` and the abstract operations it performs.
 */
export type RealmMethod = readonly [name: string, length: number, requires: readonly string[]];

/** The catalog id of the member `name` of the intrinsic `parent` (`%Object.prototype.hasOwnProperty%`). */
export const realmMethodId = (parent: string, name: string) => `%${parent}.${name}%`;
