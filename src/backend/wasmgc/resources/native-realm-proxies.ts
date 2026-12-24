// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) The realm's proxies (§10.5): the carrier type a realm reserves where it uses a proxy contract, and the
 * contracts' rows of the source objects ({@link PROXY_ROWS}) over `proxy-realm-bodies.ts`.
 */
import {
  buildIsProxyDefinition,
  buildProxyCallableDefinition,
  buildProxyCreateDefinition,
  buildProxyRevokeDefinition,
  buildProxySlotDefinition,
  createProxyCarrierType,
  type ProxyOperand,
} from "../../../runtime/wasmgc/values/proxy-realm-bodies.js";
import type { SourceObjectDefinition } from "../../../runtime/wasmgc/values/source-object-bodies.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type {
  FunctionReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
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

export interface RealmKernel {
  readonly kernel: NativeBuiltinFunctionReservations;
}

/** Where the realm holds proxies: their carrier. */
export interface ProxyCarrier {
  readonly proxies?: TypeReservation;
}

/** What the proxy rows read of the source objects' dependencies. */
export interface ProxyDependencies extends ProxyCarrier {
  readonly layouts: NativeObjectLayoutReservations;
  readonly storage: NativeObjectStorageReservations;
}

/** What tells a function value: the kernel's `match`. */
export interface FunctionTestDependencies {
  readonly kernel: { readonly functions: { readonly match: FunctionReservation } };
}

/** The carrier's type index for the bodies that abort on a proxy, where the realm holds proxies. */
export const proxyOperand = (tx: PhysicalModuleReservations, { proxies }: ProxyCarrier): ProxyOperand =>
  proxies ? { proxyTypeIdx: tx.physicalIndex(proxies) } : {};

function carrier({ proxies }: ProxyCarrier, tx: PhysicalModuleReservations): number {
  if (!proxies) throw new Error("native realm proxies: missing proxy carrier");
  return tx.physicalIndex(proxies);
}

/** The creation of a proxy, or (`linked`) of an object whose prototype is one: with its holder, where it has one. */
const createBody = (linked: boolean) => (d: ProxyDependencies, tx: PhysicalModuleReservations) =>
  buildProxyCreateDefinition(
    carrier(d, tx),
    linked,
    hasOptionalFields(d.layouts) ? [{ op: "call", funcIdx: d.storage.createNull.handle }] : [],
  );

/**
 * The rows of `js.object.is-proxy`, `js.object.proxy-*` and `js.object.create-linked`, and (#9116) of the key list a
 * for-in over a proxy fills.
 */
export const PROXY_ROWS = {
  "js.object.is-proxy": {
    signature: { params: [EXT], results: [I32] },
    body: (d: ProxyDependencies, tx: PhysicalModuleReservations) => buildIsProxyDefinition(carrier(d, tx)),
  },
  "js.object.proxy-create": {
    signature: { params: [EXT, EXT], results: [EXT] },
    body: createBody(false),
  },
  "js.object.proxy-target": {
    signature: { params: [EXT], results: [EXT] },
    body: (d: ProxyDependencies, tx: PhysicalModuleReservations) => buildProxySlotDefinition(carrier(d, tx), "target"),
  },
  "js.object.proxy-handler": {
    signature: { params: [EXT], results: [EXT] },
    body: (d: ProxyDependencies, tx: PhysicalModuleReservations) => buildProxySlotDefinition(carrier(d, tx), "handler"),
  },
  "js.object.create-linked": {
    signature: { params: [EXT, EXT, EXT], results: [EXT] },
    body: createBody(true),
  },
  "js.object.proxy-link": {
    signature: { params: [EXT], results: [EXT] },
    body: (d: ProxyDependencies, tx: PhysicalModuleReservations) => buildProxySlotDefinition(carrier(d, tx), "link"),
  },
  "js.object.proxy-revoke": {
    signature: { params: [EXT, EXT], results: [] },
    body: (d: ProxyDependencies, tx: PhysicalModuleReservations) => buildProxyRevokeDefinition(carrier(d, tx)),
  },
  "js.object.proxy-callable": {
    signature: { params: [EXT], results: [I32] },
    // `match` answers a function value's ordinal, 0 for any other value.
    body: (d: ProxyDependencies & FunctionTestDependencies, tx: PhysicalModuleReservations) =>
      buildProxyCallableDefinition(carrier(d, tx), [
        { op: "call", funcIdx: d.kernel.functions.match.handle },
        { op: "i32.const", value: 0 },
        { op: "i32.ne" },
      ]),
  },
  "js.object.key-list-create": {
    signature: { params: [], results: [EXT] },
    body: ({ kernel }: RealmKernel, tx: PhysicalModuleReservations): SourceObjectDefinition => ({
      locals: [],
      body: [{ op: "call", funcIdx: nativeBuiltinFunctionOperands(tx, kernel).newVector }],
    }),
  },
  "js.object.key-list-push": {
    signature: { params: [EXT, EXT], results: [] },
    body: ({ kernel }: RealmKernel, tx: PhysicalModuleReservations): SourceObjectDefinition => ({
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "local.get", index: 1 },
        { op: "call", funcIdx: nativeBuiltinFunctionOperands(tx, kernel).push },
      ],
    }),
  },
} as const;

/** IsCallable in the realm: the proxies' contract where the program holds them, else the kernel's function test. */
export const realmCallableTest = (
  served: readonly { readonly feature: string; readonly token: FunctionReservation }[],
  kernel: FunctionTestDependencies["kernel"],
): FuncHandle =>
  (served.find(({ feature }) => feature === "js.object.proxy-callable")?.token ?? kernel.functions.match).handle;
