// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) §28.2, §10.5: the Proxy constructor's catalog data and the handler traps the Prepared path answers. The
 * catalog's rows (`native-realm-catalog.ts`) and the IR's trap dispatch (`dynamic-proxy.ts`, `dynamic-reflect.ts`) read it; an
 * internal method of a proxy whose trap is not answered here is the realm's named run-time abort.
 */
export const PROXY_ID = "%Proxy%";
/** §28.2.1.1 Proxy(target, handler): `length` 2, [[Construct]] only. */
export const PROXY_LENGTH = 2;
/** §28.2.2.1.1 The algorithm each revocation function binds its proxy to. */
export const REVOKER_ID = "%Proxy.revoker%";
/** §28.2.2.1 Proxy.revocable. */
export const PROXY_STATICS = [["revocable", 2, ["ProxyCreate", "CreateBuiltinFunction"]]] as const;

/** (#8158) The traps of the internal methods the `Object` statics and Reflect run on a proxy, (#8166) and Reflect's. */
export const OBJECT_TRAPS = [
  "getPrototypeOf",
  "isExtensible",
  "preventExtensions",
  "getOwnPropertyDescriptor",
  "defineProperty",
  "setPrototypeOf",
  "ownKeys",
] as const;
export type ObjectTrap = (typeof OBJECT_TRAPS)[number];

/**
 * The traps whose internal methods the Prepared path answers: [[HasProperty]], [[Get]], [[Set]] and [[Delete]]
 * (§10.5.7-10.5.10), which the member access and the `in` operator run, and (#8158) the internal methods the `Object`
 * statics and Reflect run: [[GetPrototypeOf]], [[IsExtensible]], [[PreventExtensions]] and [[GetOwnProperty]]
 * (§10.5.1, §10.5.3-10.5.5), (#8166) [[DefineOwnProperty]] (§10.5.6), (#8211) [[SetPrototypeOf]] (§10.5.2), (#8676) [[OwnPropertyKeys]] (§10.5.11).
 */
export const PROXY_TRAPS = ["has", "get", "set", "deleteProperty", ...OBJECT_TRAPS] as const;
export type ProxyTrap = (typeof PROXY_TRAPS)[number];
