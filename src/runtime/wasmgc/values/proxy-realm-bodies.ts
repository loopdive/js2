// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) The Prepared realm's proxy carrier (§10.5): a struct of its own, no ordinary object, holding
 * [[ProxyTarget]] and [[ProxyHandler]]. (#8596) An ordinary object whose prototype is a proxy is one too: its own
 * properties are the target's, its handler has no traps, and the link is its [[Prototype]]. The IR dispatches the
 * internal methods it answers before any realm operation (`dynamic-proxy.ts`). A realm body that casts to an ordinary
 * object traps on a proxy; one that first tests "is an object" (an ordinary object or a closure) asks
 * {@link abortOnProxy} before.
 */
import type { Instr, LocalDef } from "../../../wasm/model/instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";

type Definition = { readonly locals: LocalDef[]; readonly body: Instr[] };

const PROXY_FIELD = { target: 0, handler: 1, link: 2 } as const;

export const createProxyCarrierType = (): StructTypeDef => ({
  kind: "struct",
  name: "$Proxy",
  fields: [
    { name: "[[ProxyTarget]]", type: { kind: "externref" }, mutable: false },
    { name: "[[ProxyHandler]]", type: { kind: "externref" }, mutable: false },
    { name: "link", type: { kind: "externref" }, mutable: false },
  ],
});

const proxy = (proxyTypeIdx: number): Instr[] => [
  { op: "local.get", index: 0 },
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: proxyTypeIdx },
];
const isProxy = (proxyTypeIdx: number, value: number): Instr[] => [
  { op: "local.get", index: value },
  { op: "any.convert_extern" },
  { op: "ref.test", typeIdx: proxyTypeIdx },
];

/** The operand {@link abortOnProxy} takes: the proxy carrier, where the realm holds proxies. */
export interface ProxyOperand {
  readonly proxyTypeIdx?: number;
}

/**
 * (#8064) The run-time abort where the local `value` is a proxy, before a test that knows an ordinary object and a
 * closure alone and would take it for no object. Nothing in a realm that holds no proxies.
 */
export const abortOnProxy = ({ proxyTypeIdx }: ProxyOperand, value: number): Instr[] =>
  proxyTypeIdx === undefined
    ? []
    : [...isProxy(proxyTypeIdx, value), { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] }];

/** `(externref) -> i32`: whether param 0 is a proxy. */
export const buildIsProxyDefinition = (proxyTypeIdx: number): Definition => ({
  locals: [],
  body: isProxy(proxyTypeIdx, 0),
});

/**
 * `(target, handler) -> externref`: §10.5.14 ProxyCreate's new proxy. `linked`: `(target, handler, link)`, a new object
 * with the own properties of `target` and the prototype `link`.
 */
export const buildProxyCreateDefinition = (proxyTypeIdx: number, linked: boolean): Definition => ({
  locals: [],
  body: [
    { op: "local.get", index: 0 },
    { op: "local.get", index: 1 },
    linked ? { op: "local.get", index: 2 } : { op: "ref.null.extern" },
    { op: "struct.new", typeIdx: proxyTypeIdx },
    { op: "extern.convert_any" },
  ],
});

/**
 * `(externref) -> externref`: the proxy param 0's [[ProxyTarget]], [[ProxyHandler]] or link (`field`), null for no
 * link.
 */
export const buildProxySlotDefinition = (proxyTypeIdx: number, field: keyof typeof PROXY_FIELD): Definition => ({
  locals: [],
  body: [...proxy(proxyTypeIdx), { op: "struct.get", typeIdx: proxyTypeIdx, fieldIdx: PROXY_FIELD[field] }],
});
