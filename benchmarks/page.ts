// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9449) The page of the benchmarks that use `document`: a mock, since Node has no DOM, that all lanes share. */
import { domImports, domStrings } from "../src/runtime/direct-dom.js";
import { DOM_CALLS } from "../src/shared/contracts/direct-dom.js";
import { PageHost } from "../src/runtime/page-host.js";
import { EMBEDDER_PAGE } from "../src/shared/contracts/page-abi.js";

export class MockElement {
  tagName: string;
  textContent = "";
  children: MockElement[] = [];
  attributes: Record<string, string> = {};
  classList: Set<string> = new Set();
  style: Record<string, string> = {};

  constructor(tag: string) {
    this.tagName = tag;
  }
  setAttribute(name: string, value: string) {
    this.attributes[name] = value;
  }
  getAttribute(name: string) {
    return this.attributes[name] ?? null;
  }
  appendChild(child: MockElement) {
    this.children.push(child);
  }
}

class MockDocument {
  /** What the page's end of the exchange knows a document by. */
  readonly nodeType = 9;
  // Supply the same receiver prototypes as a browser window without creating a probe element.
  readonly defaultView = { Element: MockElement, Node: MockElement };

  createElement(tag: string): MockElement {
    return new MockElement(tag);
  }
  querySelector(_sel: string): MockElement | null {
    return new MockElement("div");
  }
}

export const mockDocument = new MockDocument() as MockDocument & Document;

/** An instance of a module that was compiled with `usesPage`. */
export function startOnPage(
  module: WebAssembly.Module,
  domRoot: Document | Element | ShadowRoot = mockDocument,
): WebAssembly.Instance {
  if (WebAssembly.Module.imports(module).some((i) => i.module === "env" && Object.hasOwn(DOM_CALLS, i.name))) {
    const direct: WebAssembly.Instance = new WebAssembly.Instance(module, {
      env: domImports({ pageAccess: "trusted", domRoot }, () => direct.exports),
      ...domStrings(),
    });
    return direct;
  }
  const page = new PageHost({ pageAccess: "trusted", domRoot }, () => instance.exports as Record<string, Function>);
  const instance: WebAssembly.Instance = new WebAssembly.Instance(module, {
    [EMBEDDER_PAGE.module]: { [EMBEDDER_PAGE.name]: page.exchange },
  });
  return instance;
}
