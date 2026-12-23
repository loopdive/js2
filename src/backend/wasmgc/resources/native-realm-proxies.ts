// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) The realm's proxies (§10.5): the carrier type a realm reserves where it uses a proxy contract, and the
 * contracts' rows of the source objects ({@link PROXY_ROWS}) over `proxy-realm-bodies.ts`.
 */
import {
  buildIsProxyDefinition,
  buildProxyCreateDefinition,
  buildProxySlotDefinition,
  createProxyCarrierType,
  type ProxyOperand,
} from "../../../runtime/wasmgc/values/proxy-realm-bodies.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { hasOptionalFields, type NativeObjectLayoutReservations } from "./native-object-layouts.js";
import type { NativeObjectStorageReservations } from "./native-object-storage.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

/** Whether a realm that uses `features` holds proxies: it calls one of the proxy contracts. */
export const usesProxies = (features: readonly string[]): boolean =>
  features.some((feature) => feature === "js.object.is-proxy" || feature.startsWith("js.object.proxy-"));

export const reserveNativeRealmProxies = (
  tx: PhysicalModuleReservations,
  key: string,
  layouts: NativeObjectLayoutReservations,
): TypeReservation => tx.reserveType(key, createProxyCarrierType(hasOptionalFields(layouts)));

/** Where the realm holds proxies: their carrier. */
export interface ProxyCarrier {
  readonly proxies?: TypeReservation;
}

/** What the proxy rows read of the source objects' dependencies. */
export interface ProxyDependencies extends ProxyCarrier {
  readonly layouts: NativeObjectLayoutReservations;
  readonly storage: NativeObjectStorageReservations;
}

/** The carrier's type index for the bodies that abort on a proxy, where the realm holds proxies. */
export const proxyOperand = (tx: PhysicalModuleReservations, { proxies }: ProxyCarrier): ProxyOperand =>
  proxies ? { proxyTypeIdx: tx.physicalIndex(proxies) } : {};

function carrier({ proxies }: ProxyCarrier, tx: PhysicalModuleReservations): number {
  if (!proxies) throw new Error("native realm proxies: missing proxy carrier");
  return tx.physicalIndex(proxies);
}

/** The rows of `js.object.is-proxy` and `js.object.proxy-*`. */
export const PROXY_ROWS = {
  "js.object.is-proxy": {
    signature: { params: [EXT], results: [I32] },
    body: (d: ProxyDependencies, tx: PhysicalModuleReservations) => buildIsProxyDefinition(carrier(d, tx)),
  },
  "js.object.proxy-create": {
    signature: { params: [EXT, EXT], results: [EXT] },
    body: (d: ProxyDependencies, tx: PhysicalModuleReservations) =>
      buildProxyCreateDefinition(
        carrier(d, tx),
        hasOptionalFields(d.layouts) ? [{ op: "call", funcIdx: d.storage.createNull.handle }] : [],
      ),
  },
  "js.object.proxy-target": {
    signature: { params: [EXT], results: [EXT] },
    body: (d: ProxyDependencies, tx: PhysicalModuleReservations) => buildProxySlotDefinition(carrier(d, tx), "target"),
  },
  "js.object.proxy-handler": {
    signature: { params: [EXT], results: [EXT] },
    body: (d: ProxyDependencies, tx: PhysicalModuleReservations) => buildProxySlotDefinition(carrier(d, tx), "handler"),
  },
} as const;
