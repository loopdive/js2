// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8039) The Prepared realm's proxy carrier (§10.5): a struct of its own, no ordinary object, holding
 * [[ProxyTarget]] and [[ProxyHandler]]. (#8596) An ordinary object whose prototype is a proxy is one too: its own
 * properties are the target's, its handler has no traps, and the link is its [[Prototype]]. The IR dispatches the
 * internal methods it answers before any realm operation (`dynamic-proxy.ts`). A realm body that casts to an ordinary
 * object traps on a proxy; one that first tests "is an object" (an ordinary object or a closure) asks
 * {@link abortOnProxy} before.
 */
import type { LocalDef } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";

type Definition = { readonly locals: LocalDef[]; readonly body: NeutralInstr[] };

/** `link`: null for a proxy. `elements`, in a program with private elements alone: the ordinary object that holds the proxy's own (#8385). */
export const PROXY_FIELD = { target: 0, handler: 1, link: 2, elements: 3 } as const;

export const createProxyCarrierType = (holdsPrivateElements: boolean): StructTypeDef => ({
  kind: "struct",
  name: "$Proxy",
  fields: [
    { name: "[[ProxyTarget]]", type: { kind: "externref" }, mutable: false },
    { name: "[[ProxyHandler]]", type: { kind: "externref" }, mutable: true },
    { name: "link", type: { kind: "externref" }, mutable: false },
    ...(holdsPrivateElements
      ? [{ name: "[[PrivateElements]]", type: { kind: "externref" as const }, mutable: false }]
      : []),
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
 * (#8064) The run-time abort where the local `value` is a proxy, before a test that knows an ordinary object and a
 * closure alone and would take it for no object. Nothing in a realm that holds no proxies.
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

/**
 * (#8602) Widens the i32 test on the stack by "or the externref `local` holds a proxy", where the realm holds proxies:
 * a function's place takes a proxy too, whose [[Call]] the realm's built-in caller runs.
 */
export const orProxyTest = (local: number, proxyTypeIdx: number | undefined): NeutralInstr[] =>
  proxyTypeIdx === undefined
    ? []
    : [
        { op: "local.get", index: local },
        { op: "value.to_object" },
        { op: "object.is", type: proxyTypeIdx },
        { op: "i32.or" },
      ];

/**
 * `(target, handler) -> externref`: §10.5.14 ProxyCreate's new proxy. `linked`: `(target, handler, link)`, a new object
 * with the own properties of `target` and the prototype `link`. Its private elements, where the carrier holds them, are
 * those of the new object `elements` pushes.
 */
export const buildProxyCreateDefinition = (
  proxyTypeIdx: number,
  linked: boolean,
  elements: readonly NeutralInstr[],
): Definition => ({
  locals: [],
  body: [
    { op: "local.get", index: 0 },
    { op: "local.get", index: 1 },
    linked ? { op: "local.get", index: 2 } : { op: "value.null" },
    ...elements,
    { op: "record.new", type: proxyTypeIdx },
    { op: "value.from_object" },
  ],
});

/**
 * `(externref) -> externref`: the proxy param 0's [[ProxyTarget]], [[ProxyHandler]] or link (`field`), null for no
 * link.
 */
export const buildProxySlotDefinition = (proxyTypeIdx: number, field: "target" | "handler" | "link"): Definition => ({
  locals: [],
  body: [...proxy(proxyTypeIdx), { op: "record.get", type: proxyTypeIdx, field: PROXY_FIELD[field] }],
});

/**
 * (#8602) `(externref) -> i32`: IsCallable(param 0). `isFunction` answers for a value that is no proxy; a proxy has
 * [[Call]] where its target has it (§10.5.14 step 7), so param 0 walks to the innermost target first. The realm's own
 * functions (ToPropertyDescriptor) ask it, which cannot call the program's walk (`proxyBase`).
 */
export const buildProxyCallableDefinition = (
  proxyTypeIdx: number,
  isFunction: readonly NeutralInstr[],
): Definition => ({
  locals: [],
  body: [
    {
      op: "loop",
      blockType: { kind: "empty" },
      body: [
        ...buildIsProxyDefinition(proxyTypeIdx).body,
        {
          op: "if",
          blockType: { kind: "empty" },
          then: [
            ...buildProxySlotDefinition(proxyTypeIdx, "target").body,
            { op: "local.set", index: 0 },
            { op: "br", depth: 1 },
          ],
        },
      ],
    },
    { op: "local.get", index: 0 },
    ...isFunction,
  ],
});

/**
 * (#8254) `(externref, externref) -> ()`: stores param 1, the absent handler that marks the proxy param 0 revoked. The
 * target stays, which decides whether the proxy has [[Call]] and [[Construct]].
 */
export const buildProxyRevokeDefinition = (proxyTypeIdx: number): Definition => ({
  locals: [],
  body: [
    ...proxy(proxyTypeIdx),
    { op: "local.get", index: 1 },
    { op: "record.set", type: proxyTypeIdx, field: PROXY_FIELD.handler },
  ],
});
