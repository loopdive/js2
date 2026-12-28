// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A page handle in capability mode always denotes a frozen, prototype-free view. */
import type { PageRequest } from "../shared/contracts/page-abi.js";
import { mountedDocument } from "./page-mount.js";
import type { PageGlobals, PageRoot } from "./page-host.js";
import { type Holder, isHolder } from "./page-values.js";

const reserved = new Set(["__proto__", "constructor", "prototype", "caller", "callee", "arguments"]);
const allowed = (key: string) => !reserved.has(key) && !key.startsWith("@@");
const noop = () => {};

// New ABI operations must opt in here. In particular a method selected on a host
// prototype has no meaning for the views below.
const permitted = new Set<PageRequest[0]>([
  "global",
  "get",
  "has",
  "owns",
  "keys",
  "takes",
  "call",
  "set",
  "arguments",
  "answer",
  "throw",
  "settle",
]);

export function checkGrantRequest([operation, , member]: PageRequest): void {
  if (!permitted.has(operation) || typeof member !== "string") throw new TypeError("Operation not granted by the page");
}

export class PageGrants {
  readonly window: Holder = Object.create(null);
  readonly document?: Holder;
  private readonly checks = new WeakMap<Holder, () => void>();
  private readonly views = new WeakMap<Holder, Holder>();

  constructor(root: PageRoot | undefined, globals: PageGlobals) {
    if (root && "nodeType" in root) {
      const mount = root.nodeType === 9 ? (root as Document).body : (root as Element | ShadowRoot);
      if (!mount) throw new TypeError("The page has no body");
      this.document = mountedDocument(mount, this.expose);
    } else if (root) {
      this.document = this.expose({
        body: root.body,
        createElement: root.createElement.bind(root),
        contains: root.contains.bind(root),
      });
    }
    this.copy(this.window, globals, true);
    Object.assign(this.window, { window: this.window, self: this.window });
    if (this.document) this.window.document = this.document;
    this.expose(this.window);
  }

  private readonly expose = (view: Holder, check = noop): Holder => {
    Object.setPrototypeOf(view, null);
    this.checks.set(view, check);
    return Object.freeze(view);
  };

  /** Snapshot own data properties. Never look up a method on a prototype or run a getter. */
  private copy(view: Holder, source: Holder, global = false): void {
    for (const [key, descriptor] of Object.entries(Object.getOwnPropertyDescriptors(source))) {
      if (!allowed(key) || !descriptor.enumerable || !("value" in descriptor)) continue;
      if (global && (key === "window" || key === "self" || key === "document")) continue;
      const value = descriptor.value;
      view[key] =
        typeof value === "function"
          ? (...args: unknown[]) => Reflect.apply(value, global ? undefined : source, args)
          : value;
    }
  }

  private grant(source: Holder): Holder {
    const known = this.views.get(source);
    if (known) return known;
    const view = Object.create(null);
    this.views.set(source, view);
    this.copy(view, source);
    return this.expose(view);
  }

  /** Releases only records, explicit methods and values already projected by this host. */
  project(value: Holder): Holder | null {
    if (this.checks.has(value)) return value;
    if (
      value === Object.prototype ||
      value === globalThis ||
      Object.getOwnPropertyDescriptor(value, "window")?.value === value
    )
      return null;
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== null && prototype !== Object.prototype) return null;
    return this.grant(value);
  }

  /** Preallocate only safe views. The ABI uses stable ids for supplied objects. */
  *objects() {
    for (const value of Object.values(this.window)) {
      if (!isHolder(value) || typeof value === "function" || this.isView(value)) continue;
      const view = this.project(value);
      if (view) yield view;
    }
  }

  isView(value: Holder): boolean {
    return this.checks.has(value);
  }

  check(value: Holder): void {
    const check = this.checks.get(value);
    if (!check) throw new TypeError("Unknown page capability");
    check();
  }
}
