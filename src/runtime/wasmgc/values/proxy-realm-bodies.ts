// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) The Prepared realm's proxy carrier (§10.5): a struct of its own, no ordinary object, holding
 * [[ProxyTarget]] and [[ProxyHandler]]. (#8596) An ordinary object whose prototype is a proxy is one too: its own
 * properties are the target's, its handler has no traps, and the link is its [[Prototype]]. The IR dispatches the internal methods it answers before any realm operation
 * (`dynamic-proxy.ts`). A realm body that casts to an ordinary object traps on a proxy, but one that first tests "is an
 * object" (an ordinary object or a closure) reads it as a non-object, a wrong answer (#8064).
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

/** `(externref) -> i32`: whether param 0 is a proxy. */
export const buildIsProxyDefinition = (proxyTypeIdx: number): Definition => ({
  locals: [],
  body: [{ op: "local.get", index: 0 }, { op: "any.convert_extern" }, { op: "ref.test", typeIdx: proxyTypeIdx }],
});

/** `(externref, externref) -> externref`: §10.5.14 ProxyCreate's new proxy of target param 0 and handler param 1. */
export const buildProxyCreateDefinition = (proxyTypeIdx: number): Definition => ({
  locals: [],
  body: [
    { op: "local.get", index: 0 },
    { op: "local.get", index: 1 },
    { op: "ref.null.extern" },
    { op: "struct.new", typeIdx: proxyTypeIdx },
    { op: "extern.convert_any" },
  ],
});

/** `(target, handler, link) -> externref`: a new object with the own properties of `target` and the prototype `link`. */
export const buildCreateLinkedDefinition = (proxyTypeIdx: number): Definition => ({
  locals: [],
  body: [
    { op: "local.get", index: 0 },
    { op: "local.get", index: 1 },
    { op: "local.get", index: 2 },
    { op: "struct.new", typeIdx: proxyTypeIdx },
    { op: "extern.convert_any" },
  ],
});

/** `(externref) -> externref`: the proxy param 0's [[ProxyTarget]], [[ProxyHandler]] or link (`field`), null for no link. */
export const buildProxySlotDefinition = (proxyTypeIdx: number, field: keyof typeof PROXY_FIELD): Definition => ({
  locals: [],
  body: [...proxy(proxyTypeIdx), { op: "struct.get", typeIdx: proxyTypeIdx, fieldIdx: PROXY_FIELD[field] }],
});
