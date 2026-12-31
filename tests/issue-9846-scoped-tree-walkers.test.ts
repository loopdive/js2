// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { JSDOM } from "jsdom";
import { expect, it } from "vitest";
import { DomSubtree } from "../src/runtime/dom-containment.js";
import { PageHost } from "../src/runtime/page-host.js";
import { scopedDocument } from "../src/runtime/page-document.js";
import { load } from "./helpers/web-page.js";

const PROGRAM = `
const walker = document.createTreeWalker(document, 129);
const template = document.createElement("template");
template.innerHTML = "<p>A<!--end--></p>";
export function copy(): string {
  const part = document.importNode(template.content, true);
  walker.currentNode = part;
  const first = walker.nextNode();
  const marker = walker.nextNode();
  walker.currentNode = document;
  document.body.appendChild(part);
  return [walker.root === document, walker.currentNode === document,
    first === walker.nextNode(), marker === walker.nextNode(), walker.nextNode() === null,
    document.getElementById("outside") === null, template.content.firstChild !== first].join();
}
export function keep(): void {
  walker.currentNode = document.body.firstChild!;
}
export function read(): string {
  try { return walker.nextNode() === null ? "end" : "read"; } catch { return "moved"; }
}
`;

it.each(["standalone", "linear"] as const)(
  "copies a template and confines traversal on %s",
  async (target) => {
    const { root, api, window } = await load(PROGRAM, target);
    try {
      expect(api.copy!()).toBe("true,true,true,true,true,true,true");
      expect(root.innerHTML).toBe("<p>A<!--end--></p>");
      const outside = window.document.getElementById("outside")!;
      expect(outside.textContent).toBe("out");
      api.keep!();
      outside.append(root.firstChild!);
      expect(api.read!()).toBe("moved");
      root.append(outside.lastChild!);
      expect(api.read!()).toBe("read");
    } finally {
      window.close();
    }
  },
  120_000,
);

it.each([false, true])("keeps native filters and distinct explicit roots (shadow %s)", (shadow) => {
  const { window } = new JSDOM("<section></section><aside>outside</aside>");
  try {
    const section = window.document.querySelector("section")!;
    const root = shadow ? section.attachShadow({ mode: "closed" }) : section;
    root.innerHTML = "<i></i><b><span></span></b><em></em>";
    const view = scopedDocument(root, new DomSubtree(root));
    const filter = (node: Node) => (node.nodeName === "I" ? 2 : 1);
    const walk = view.createTreeWalker(root, 1, filter);
    expect(walk.root).toBe(root);
    expect(walk.currentNode).toBe(root);
    expect(walk.filter).toBe(filter);
    expect(walk.whatToShow).toBe(1);
    expect(walk.firstChild()).toBe(root.querySelector("b"));
    expect(walk.nextSibling()).toBe(root.querySelector("em"));
    expect(walk.previousSibling()).toBe(root.querySelector("b"));
    expect(walk.lastChild()).toBe(root.querySelector("span"));
    expect(walk.previousNode()).toBe(root.querySelector("b"));
    expect(walk.parentNode()).toBe(shadow ? null : root);
    expect(walk.parentNode()).toBeNull();
    expect(() => Reflect.apply(view.createTreeWalker, view, [root, 1, 0])).toThrow(TypeError);
    expect(() => view.createTreeWalker({} as Node)).toThrow(TypeError);
    expect(() => {
      walk.currentNode = {} as Node;
    }).toThrow(TypeError);
  } finally {
    window.close();
  }
});

it("keeps document and body identities on resets in either direction", () => {
  const { window } = new JSDOM("<section></section>");
  try {
    const body = window.document.querySelector("section")!;
    const view = scopedDocument(body, new DomSubtree(body));
    for (const root of [body, view]) {
      const walk = view.createTreeWalker(root);
      for (const node of [view, body, view]) {
        walk.currentNode = node;
        expect(walk.currentNode).toBe(node);
        expect(walk.root).toBe(root);
      }
    }
  } finally {
    window.close();
  }
});

it("stops a fragment walk at the mount before calling a filter on siblings", () => {
  const { window } = new JSDOM("<main><section></section><aside>outside</aside></main>");
  try {
    const doc = window.document,
      body = doc.querySelector("section")!;
    const view = scopedDocument(body, new DomSubtree(body));
    const fragment = doc.createDocumentFragment(),
      child = doc.createElement("i");
    fragment.append(child);
    const seen: Node[] = [];
    const walk = view.createTreeWalker(fragment, 1, {
      acceptNode(node) {
        seen.push(node);
        return 1;
      },
    });
    expect(walk.nextNode()).toBe(child);
    body.append(fragment);
    expect(walk.nextNode()).toBeNull();
    expect(walk.currentNode).toBe(child);
    expect(seen).toEqual([child]);
    body.append(doc.createElement("b"));
    expect(walk.nextNode()).toBe(body.lastChild);
  } finally {
    window.close();
  }
});

it("restores the cursor when the filter moves its candidate outside", () => {
  const { window } = new JSDOM("<section><i></i></section><aside></aside>");
  try {
    const doc = window.document;
    const body = doc.querySelector("section")!;
    const view = scopedDocument(body, new DomSubtree(body));
    const walker = view.createTreeWalker(view, 1, (node) => {
      doc.querySelector("aside")!.append(node);
      return 1;
    });
    expect(walker.nextNode()).toBeNull();
    expect(walker.currentNode).toBe(view);
    expect(walker.nextNode()).toBeNull();
  } finally {
    window.close();
  }
});

it("reads the body of an embedder-supplied document once at setup", () => {
  let reads = 0;
  const domRoot = {
    get body() {
      reads++;
      return {};
    },
    contains() {
      return false;
    },
    createElement() {
      return {};
    },
  };
  const host = new PageHost({ domRoot }, () => undefined);
  expect(host.exchange).toBeTypeOf("function");
  expect(reads).toBe(1);
});
