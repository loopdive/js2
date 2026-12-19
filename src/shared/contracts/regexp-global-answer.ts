// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7700) `js.object.regexp-global`'s answers: whether a RegExp is global as Get(R, "flags") would see it, read from
 * its matcher, or `shadowed` where R has an own property besides `lastIndex`, which may stand in for a flag getter, or
 * (#8150) where a write has changed %RegExp.prototype%.
 * Shared by the IR, which branches on them, and the realm body that returns them, so neither imports the other.
 */
// The shadow check covers own properties only. A prototype swap is impossible today (`Object.setPrototypeOf` is not
// held and the `__proto__` row is unavailable); a lane that adds either must extend `__realm_regexp_global`.
export const REGEXP_GLOBAL_ANSWER = Object.freeze({ shadowed: -1, global: 1 } as const);
