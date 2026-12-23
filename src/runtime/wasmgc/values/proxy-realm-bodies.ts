// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) The Prepared realm's proxy carrier (§10.5): a struct of its own, no ordinary object, holding
 * [[ProxyTarget]] and [[ProxyHandler]]. The IR dispatches the internal methods it answers before any realm operation
 * (`dynamic-proxy.ts`). A realm body that casts to an ordinary object traps on a proxy; one that first tests "is an
 * object" (an ordinary object or a closure) asks {@link abortOnProxy} before.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";

type Definition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };

const PROXY_FIELD = { target: 0, handler: 1 } as const;

export const createProxyCarrierType = (): StructTypeDef => ({
  kind: "struct",
  name: "$Proxy",
  fields: [
    { name: "[[ProxyTarget]]", type: { kind: "externref" }, mutable: false },
    { name: "[[ProxyHandler]]", type: { kind: "externref" }, mutable: false },
  ],
});

const proxy = (proxyTypeIdx: number): NeutralInstr[] => [
  { op: "local.get", index: 0 },
  { op: "value.to_object" },
  { op: "object.as", type: proxyTypeIdx },
];
const isProxy = (proxyTypeIdx: number, value: number): NeutralInstr[] => [
  { op: "local.get", index: value },
  { op: "value.to_object" },
  { op: "object.is", type: proxyTypeIdx },
];

/** The operand {@link abortOnProxy} takes: the proxy carrier, where the realm holds proxies. */
export interface ProxyOperand {
  readonly proxyTypeIdx?: number;
}

/**
 * (#8064) The run-time abort where the local `value` is a proxy, before a test that knows an ordinary object and a closure alone
 * and would take it for no object. Nothing in a realm that holds no proxies.
 */
export const abortOnProxy = ({ proxyTypeIdx }: ProxyOperand, value: number): NeutralInstr[] =>
  proxyTypeIdx === undefined
    ? []
    : [...isProxy(proxyTypeIdx, value), { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] }];

/** `(externref) -> i32`: whether param 0 is a proxy. */
export const buildIsProxyDefinition = (proxyTypeIdx: number): Definition => ({
  locals: [],
  body: isProxy(proxyTypeIdx, 0),
});

/** `(externref, externref) -> externref`: §10.5.14 ProxyCreate's new proxy of target param 0 and handler param 1. */
export const buildProxyCreateDefinition = (proxyTypeIdx: number): Definition => ({
  locals: [],
  body: [
    { op: "local.get", index: 0 },
    { op: "local.get", index: 1 },
    { op: "record.new", type: proxyTypeIdx },
    { op: "value.from_object" },
  ],
});

/** `(externref) -> externref`: the proxy param 0's [[ProxyTarget]] or [[ProxyHandler]] (`field`). */
export const buildProxySlotDefinition = (proxyTypeIdx: number, field: keyof typeof PROXY_FIELD): Definition => ({
  locals: [],
  body: [...proxy(proxyTypeIdx), { op: "record.get", type: proxyTypeIdx, field: PROXY_FIELD[field] }],
});
