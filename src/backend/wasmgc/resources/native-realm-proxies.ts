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
import {
  buildLinkProxyDefinition,
  inheritsFromProxy,
  type SlottedTypes,
} from "../../../runtime/wasmgc/values/proxy-link-bodies.js";
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type {
  FunctionReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import {
  nativeBuiltinFunctionOperands,
  type NativeBuiltinFunctionReservations,
  type ProxyLinkReservations,
} from "./native-builtin-functions.js";
import { hasOptionalFields, type NativeObjectLayoutReservations } from "./native-object-layouts.js";
import type { NativeObjectStorageReservations } from "./native-object-storage.js";
import type { NativeRealmWrappers } from "./native-realm-wrappers.js";
import type { NativeSourceObjectRow } from "./native-source-objects.js";
import { reserveOrdinarySlotSubtype } from "./native-slot-carriers.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

/** Whether a realm that uses `features` holds proxies: it calls one of the proxy contracts. */
const usesProxies = (features: readonly string[]): boolean =>
  features.some((feature) => /^js\.object\.(is-proxy|link-proxy|proxy-)/.test(feature));

export interface RealmKernel {
  readonly kernel: NativeBuiltinFunctionReservations;
}

/** Where the realm holds proxies: their carrier. */
export interface ProxyCarrier {
  readonly proxies?: TypeReservation;
}

/** The contract that makes a proxy the prototype of an object that exists, and (#9756) the one that makes it a function's. */
const LINK_PROXY = "js.object.link-proxy";
const LINK_HERITAGE = "js.object.link-constructor-heritage";
export const linksProxies = (features: readonly string[]): boolean =>
  features.includes(LINK_PROXY) || (usesProxies(features) && features.includes(LINK_HERITAGE));

/**
 * Where a realm that uses `features` holds proxies: their carrier, and (#9401) where it links an ordinary object to one,
 * what stands for it in the link (`proxy-link-bodies.ts`).
 */
export const reserveNativeRealmProxies = (
  tx: PhysicalModuleReservations,
  key: string,
  layouts: NativeObjectLayoutReservations,
  features: readonly string[],
): ProxyCarrier & { readonly proxyLink?: ProxyLinkReservations } => ({
  ...(usesProxies(features) && {
    proxies: tx.reserveType(key + ":proxies", createProxyCarrierType(hasOptionalFields(layouts))),
  }),
  ...(linksProxies(features) && {
    proxyLink: {
      type: reserveOrdinarySlotSubtype(tx, key, layouts.object, "proxy-link"),
      linked: tx.reserveGlobal(key + ":proxy-linked", "__proxy_linked", I32, true),
    },
  }),
});

/** What the proxy rows read of the source objects' dependencies. */
export interface ProxyDependencies extends ProxyCarrier {
  readonly layouts: NativeObjectLayoutReservations;
  readonly storage: NativeObjectStorageReservations;
}

/** The carriers whose objects have internal slots and no brand. */
export interface SlottedDependencies {
  readonly wrappers?: NativeRealmWrappers;
  readonly promises?: { readonly carrier: TypeReservation };
}
const slottedTypes = ({ wrappers, promises }: SlottedDependencies, tx: PhysicalModuleReservations): SlottedTypes => ({
  wrappers: wrappers ? Object.values(wrappers.layouts.types).map((type) => tx.physicalIndex(type)) : [],
  promises: promises ? [tx.physicalIndex(promises.carrier)] : [],
});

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

const links = ({ kernel }: RealmKernel, tx: PhysicalModuleReservations) =>
  nativeBuiltinFunctionOperands(tx, kernel).proxyLink;

function requiredLinks(d: RealmKernel, tx: PhysicalModuleReservations) {
  const operands = links(d, tx);
  if (!operands) throw new Error("native realm proxies: missing the stand-in of a linked proxy");
  return operands;
}

const proxyTest = { params: [EXT], results: [I32] };
const proxyWalk = {
  name: "proxy-walk",
  signature: proxyTest,
  body: (d: SlottedDependencies & RealmKernel, tx: PhysicalModuleReservations) =>
    inheritsFromProxy(requiredLinks(d, tx), slottedTypes(d, tx)),
};

const slotRow = (field: "target" | "handler" | "link") => ({
  signature: { params: [EXT], results: [EXT] },
  body: (d: ProxyDependencies & RealmKernel, tx: PhysicalModuleReservations) =>
    buildProxySlotDefinition(carrier(d, tx), field, links(d, tx)),
});

/** The creation of a proxy, or (`linked`) of an object whose prototype is one: with its holder, where it has one. */
const createBody = (linked: boolean) => (d: ProxyDependencies, tx: PhysicalModuleReservations) =>
  buildProxyCreateDefinition(
    carrier(d, tx),
    linked,
    hasOptionalFields(d.layouts) ? [{ op: "call", funcIdx: d.storage.createNull.handle }] : [],
  );

/**
 * The rows of `js.object.is-proxy`, `js.object.proxy-*`, `js.object.create-linked` and `js.object.link-proxy`, and
 * (#9116) of the key list a for-in over a proxy fills.
 */
export const PROXY_ROWS = {
  "js.object.is-proxy": {
    signature: proxyTest,
    own: (features) => (linksProxies(features) ? [proxyWalk] : []),
    body: (d, tx, _records: unknown, [walk]) =>
      buildIsProxyDefinition(
        carrier(d, tx),
        walk === undefined ? undefined : { linked: requiredLinks(d, tx).linked, walk },
      ),
  },
  "js.object.proxy-create": {
    signature: { params: [EXT, EXT], results: [EXT] },
    body: createBody(false),
  },
  "js.object.proxy-target": slotRow("target"),
  "js.object.proxy-handler": slotRow("handler"),
  "js.object.create-linked": {
    signature: { params: [EXT, EXT, EXT], results: [EXT] },
    body: createBody(true),
  },
  "js.object.proxy-link": slotRow("link"),
  [LINK_PROXY]: {
    signature: { params: [EXT, EXT], results: [I32] },
    body: (d, tx) =>
      buildLinkProxyDefinition(
        { ...requiredLinks(d, tx), createNull: d.storage.createNull.handle },
        slottedTypes(d, tx),
      ),
  },
  "js.object.proxy-revoke": {
    signature: { params: [EXT, EXT], results: [] },
    body: (d, tx) => buildProxyRevokeDefinition(carrier(d, tx)),
  },
  "js.object.proxy-callable": {
    signature: { params: [EXT], results: [I32] },
    // `match` answers a function value's ordinal, 0 for any other value.
    body: (d, tx) =>
      buildProxyCallableDefinition(carrier(d, tx), [
        { op: "call", funcIdx: d.kernel.functions.match.handle },
        { op: "i32.const", value: 0 },
        { op: "i32.ne" },
      ]),
  },
  "js.object.key-list-create": {
    signature: { params: [], results: [EXT] },
    body: ({ kernel }, tx) => ({
      locals: [],
      body: [{ op: "call", funcIdx: nativeBuiltinFunctionOperands(tx, kernel).newVector }],
    }),
  },
  "js.object.key-list-push": {
    signature: { params: [EXT, EXT], results: [] },
    body: ({ kernel }, tx) => ({
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "local.get", index: 1 },
        { op: "call", funcIdx: nativeBuiltinFunctionOperands(tx, kernel).push },
      ],
    }),
  },
} as const satisfies Record<string, NativeSourceObjectRow>;

/** IsCallable in the realm: the proxies' contract where the program holds them, else the kernel's function test. */
export const realmCallableTest = (
  served: readonly { readonly feature: string; readonly token: FunctionReservation }[],
  kernel: FunctionTestDependencies["kernel"],
): FuncHandle =>
  (served.find(({ feature }) => feature === "js.object.proxy-callable")?.token ?? kernel.functions.match).handle;
