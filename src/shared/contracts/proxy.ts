// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) §28.2, §10.5: the Proxy constructor's catalog data and the handler traps the Prepared path answers. The
 * catalog's rows (`native-realm-catalog.ts`) and the IR's trap dispatch (`dynamic-proxy.ts`, `dynamic-reflect.ts`) read it; an
 * internal method of a proxy whose trap is not answered here is the realm's named run-time abort.
 */
export const PROXY_ID = "%Proxy%";
/** §28.2.1.1 Proxy(target, handler): `length` 2, [[Construct]] only. */
export const PROXY_LENGTH = 2;
/** §28.2.2.1 Proxy.revocable: a function object without an algorithm yet (its call is the realm's named abort). */
export const PROXY_STATICS = [["revocable", 2, ["ProxyCreate", "CreateBuiltinFunction"]]] as const;

/**
 * The traps whose internal methods the Prepared path answers: [[HasProperty]], [[Get]], [[Set]] and [[Delete]]
 * (§10.5.7-10.5.10).
 */
export const PROXY_TRAPS = ["has", "get", "set", "deleteProperty"] as const;
export type ProxyTrap = (typeof PROXY_TRAPS)[number];
