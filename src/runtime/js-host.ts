// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { JsOperation } from "../shared/contracts/js-host.js";
import { PageGrants } from "./page-grants.js";
import type { PageOptions } from "./page-host.js";
import type { Holder } from "./page-values.js";
import type { PrintOptions } from "./console-output.js";

/** Use exactly the views of the page capability. No native node leaves this adapter. */
function mounted(options: PageOptions) {
  if (Object.hasOwn(options, "onRequest") && options.onRequest)
    throw new TypeError("Page request observers require the general page bridge");
  const root = Object.hasOwn(options, "domRoot") ? options.domRoot : undefined;
  const grants = new PageGrants(root, {});
  function document() {
    if (!grants.document) throw new ReferenceError("document is not defined");
    return grants.document;
  }
  return {
    Page_createElement: (tag: string) => document().createElement(tag),
    Page_appendChild: (parent: Holder, child: Holder) => {
      grants.check(parent);
      grants.check(child);
      parent.appendChild(child);
    },
    Page_body: () => document().body,
    Page_getElementById: (id: string) => document().getElementById(id),
    Page_querySelector: (query: string) => document().querySelector(query),
    Page_getText: (node: Holder) => {
      grants.check(node);
      return node.textContent;
    },
    Page_setText: (node: Holder, value: string) => {
      grants.check(node);
      node.textContent = value;
    },
  };
}

/** A direct throw leaves Wasm immediately. No program with a handler uses this ABI. */
export function jsHostImports(options: PageOptions & PrintOptions, usesPage: boolean) {
  const print = Object.hasOwn(options, "print") ? options.print : undefined;
  const log = (value: string | number) => {
    if (print) print(Object.is(value, -0) ? "-0" : String(value));
    else console.log(value);
  };
  return {
    Console_logNumber: log,
    Console_logText: log,
    Throw_Error: (message: string) => {
      throw new Error(message);
    },
    Throw_TypeError: (message: string) => {
      throw new TypeError(message);
    },
    Throw_RangeError: (message: string) => {
      throw new RangeError(message);
    },
    Throw_SyntaxError: (message: string) => {
      throw new SyntaxError(message);
    },
    ...(usesPage ? mounted(options) : {}),
  } satisfies Partial<Record<JsOperation, Function>>;
}
