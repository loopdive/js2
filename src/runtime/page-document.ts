// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { DomSubtree } from "./dom-containment.js";

type Mount = Element | ShadowRoot;
type View = { readonly body: Mount };
type Movement = Exclude<keyof TreeWalker, "currentNode" | "root" | "filter" | "whatToShow">;

/** (#9846) The page's real document stays outside the mount. A walk starting
 * at the program's document uses the mount as its native traversal root. */
export function scopedDocument(body: Mount, part: DomSubtree) {
  const view = {
    body,
    getElementById: (id: unknown): Element | null => body.querySelector(`[id=${JSON.stringify(String(id))}]`),
    createTreeWalker(node: Node | View, whatToShow?: number, filter?: NodeFilter | null): ScopedWalker {
      return new ScopedWalker(view, part, node, whatToShow, filter);
    },
  };
  return view;
}

/** A walker can leave its original fragment when the page moves the current
 * node. Refuse outside candidates before even the program's filter sees them. */
function within(part: DomSubtree, filter: NodeFilter | null): NodeFilter {
  if (filter !== null && typeof filter !== "function" && typeof filter !== "object")
    throw new TypeError("TreeWalker filter must be a function or object");
  return (node) => {
    if (!part.holds(node)) return 2; // FILTER_REJECT
    if (filter === null) return 1; // FILTER_ACCEPT
    return typeof filter === "function" ? filter(node) : filter.acceptNode(node);
  };
}

class ScopedWalker {
  readonly #walker: TreeWalker;
  readonly #part: DomSubtree;
  readonly #view: View;
  readonly #root: Node | View;
  readonly #filter: NodeFilter | null;
  #current: Node | View;

  constructor(view: View, part: DomSubtree, root: Node | View, mask?: number, filter: NodeFilter | null = null) {
    this.#view = view;
    this.#part = part;
    this.#root = this.#current = root;
    this.#filter = filter;
    const native = root === view ? view.body : (root as Node);
    this.#walker = view.body.ownerDocument.createTreeWalker(native, mask, within(part, filter));
  }

  get root() {
    return this.#root;
  }
  get filter() {
    return this.#filter;
  }
  get whatToShow() {
    return this.#walker.whatToShow;
  }

  // The document and the body have different identities even though both
  // correspond to the same native node. Remember which one the caller set.
  get currentNode() {
    return this.#current;
  }
  set currentNode(node: Node | View) {
    this.#walker.currentNode = node === this.#view ? this.#view.body : (node as Node);
    this.#current = node;
  }

  #move(method: Movement) {
    const before = this.#walker.currentNode;
    const position = this.#current;
    if (!this.#part.holds(before)) throw new Error("The page moved the walker outside the program's element");
    const result = this.#walker[method]();
    if (!result) return null;
    // The filter itself may have moved the candidate.
    if (!this.#part.holds(result)) {
      this.#walker.currentNode = before;
      this.#current = position;
      return null;
    }
    this.#current = this.#root === this.#view && result === this.#view.body ? this.#view : result;
    return this.#current;
  }

  nextNode() {
    return this.#move("nextNode");
  }
  previousNode() {
    return this.#move("previousNode");
  }
  parentNode() {
    return this.#move("parentNode");
  }
  firstChild() {
    return this.#move("firstChild");
  }
  lastChild() {
    return this.#move("lastChild");
  }
  nextSibling() {
    return this.#move("nextSibling");
  }
  previousSibling() {
    return this.#move("previousSibling");
  }
}
