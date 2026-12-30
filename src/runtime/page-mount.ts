// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The DOM capability. Native nodes and events never become page handles. */
import { DomSubtree } from "./dom-containment.js";
import { drawing } from "./page-drawing.js";
import type { Holder } from "./page-values.js";

const TAGS = new Set(
  "article aside b br button code div em footer h1 h2 h3 header i li main ol p pre section small span strong ul".split(
    " ",
  ),
);
const CONTROLS = new Set(["canvas", "input"]);
const EVENTS = new Set(["click", "mouseenter", "mouseleave", "input", "change"]);
const HTML = "http://www.w3.org/1999/xhtml";

function denied(): never {
  throw new TypeError("Outside the granted DOM operations");
}

// Simple selectors cannot test ancestors, siblings or state outside the mount.
function selector(value: string): string {
  if (typeof value !== "string" || !/^[.#]?[a-zA-Z_][\w-]*$/.test(value)) denied();
  return value;
}

function text(value: unknown): string {
  if (value !== null && (typeof value === "object" || typeof value === "function")) denied();
  return String(value);
}

type Mount = Element | ShadowRoot;

/** A view has only the operations below. Recheck even a retained style or listener. */
export function mountedDocument(root: Mount, expose: (view: Holder, check: () => void) => Holder): Holder {
  const part = new DomSubtree(root);
  const views = new WeakMap<Node, Holder>();
  const nodes = new WeakMap<Holder, Node>();
  const made = new WeakSet<Node>();

  function inside(node: Node): boolean {
    return part.contains(node) || (made.has(node) && made.has(node.getRootNode()));
  }

  function child(view: Holder): Node {
    const node = nodes.get(view);
    if (!node || !made.has(node) || !inside(node)) denied();
    return node;
  }

  function create(node: Node) {
    made.add(node);
    return wrap(node);
  }

  function queries(parent: Mount) {
    return {
      querySelector: (name: string) => wrap(parent.querySelector(selector(name))),
      querySelectorAll: (name: string) => Array.from(parent.querySelectorAll(selector(name)), wrap),
    };
  }

  function wrap(node: Node | null): Holder | null {
    if (!node || !inside(node)) return null;
    const known = views.get(node);
    if (known) return known;
    const element = node as HTMLElement;
    const isText = node.nodeType === 3;
    if (node !== root && !made.has(node) && !isText && !(element.namespaceURI === HTML && TAGS.has(element.localName)))
      return null;
    const check = () => {
      if (!inside(node)) throw new Error("The page has moved this node out of the program's element");
    };
    const view: Holder = {
      nodeType: node.nodeType,
      nodeName: node.nodeName,
      ownerDocument: null,
      get textContent() {
        return node.textContent;
      },
      set textContent(value) {
        check();
        if (isText && !made.has(node)) denied();
        node.textContent = value === null ? "" : text(value);
      },
    };
    for (const key of ["parentNode", "parentElement", "nextSibling", "previousSibling"] as const)
      Object.defineProperty(view, key, { get: () => (node === root ? null : wrap(node[key])) });
    if (!isText) addElement(view, node as Mount, check);
    views.set(node, expose(view, check));
    nodes.set(view, node);
    return view;
  }

  function events(node: Node, view: Holder, check: () => void) {
    const listeners = new WeakMap<Function, EventListener>();
    return {
      addEventListener(type: string, callback: Function) {
        check();
        if (!EVENTS.has(type) || typeof callback !== "function") denied();
        let listener = listeners.get(callback);
        if (!listener) {
          listener = (event) => {
            if (!inside(node) || !event.target || !part.isNode(event.target) || !inside(event.target as Node)) return;
            callback.call(view, { type: event.type, target: wrap(event.target as Node), currentTarget: view });
          };
          listeners.set(callback, listener);
        }
        node.addEventListener(type, listener);
      },
      removeEventListener(type: string, callback: Function) {
        if (!EVENTS.has(type)) denied();
        const listener = listeners.get(callback);
        if (listener) node.removeEventListener(type, listener);
      },
    };
  }

  function addElement(view: Holder, node: Mount, check: () => void) {
    const element = node as HTMLElement;
    if (made.has(node) && element.localName === "canvas") {
      const surface = drawing(element as HTMLCanvasElement, child, (context) => expose(context, check));
      Object.defineProperties(view, Object.getOwnPropertyDescriptors(surface));
    }
    if (made.has(node) && element.localName === "input") {
      const slider = element as HTMLInputElement;
      for (const key of ["min", "max", "step", "value"] as const)
        Object.defineProperty(view, key, {
          get: () => slider[key],
          set: (value: string) => {
            slider[key] = text(value);
          },
        });
    }
    const style = expose(
      {
        set cssText(value: string) {
          check();
          element.style.cssText = presentation(value);
        },
        set background(value: string) {
          check();
          element.style.background = presentation(value);
        },
      },
      check,
    );

    Object.assign(view, queries(node), events(node, view, check), { style });
    Object.defineProperties(
      view,
      Object.getOwnPropertyDescriptors({
        get tagName() {
          return element.tagName;
        },
        get id() {
          return element.id;
        },
        get firstChild() {
          return wrap(node.firstChild);
        },
        get lastChild() {
          return wrap(node.lastChild);
        },
        get children() {
          return Array.from(node.children, wrap);
        },
        get childNodes() {
          return Array.from(node.childNodes, wrap);
        },
        set innerHTML(value: string) {
          check();
          if (value !== "") denied();
          node.textContent = "";
        },
        appendChild(item: Holder) {
          check();
          return wrap(node.appendChild(child(item)));
        },
        append(...items: Holder[]) {
          check();
          node.append(...items.map(child));
        },
        removeChild(item: Holder) {
          check();
          return wrap(node.removeChild(child(item)));
        },
      }),
    );
  }

  if (
    "namespaceURI" in root &&
    (root.namespaceURI !== HTML || !(TAGS.has(root.localName) || root.localName === "body"))
  )
    denied();
  return expose(
    {
      body: wrap(root),
      ...queries(root),
      getElementById: (id: string) => wrap(root.querySelector("#" + selector(id))),
      createTextNode: (value: string) => create(root.ownerDocument.createTextNode(text(value))),
      createElement(tag: string) {
        if (!TAGS.has(tag) && !CONTROLS.has(tag)) denied();
        const node = root.ownerDocument.createElement(tag);
        if (tag === "input") (node as HTMLInputElement).type = "range";
        if (tag === "button") (node as HTMLButtonElement).type = "button";
        return create(node);
      },
    },
    () => {},
  );
}

/** Only simple layout and colour declarations, without URLs, escapes or arbitrary CSS functions. */
function presentation(value: string): string {
  if (typeof value !== "string" || /[^a-zA-Z0-9 ,.#%:;()\-]/.test(value)) denied();
  for (const declaration of value.split(";")) {
    if (!declaration.trim()) continue;
    const [key, body, extra] = declaration.split(":");
    if (extra !== undefined || !key || (body !== undefined && !LAYOUT.has(key.trim()))) denied();
    if (/[()]/.test((body ?? key).replace(/(?:rgba?|repeat)\([0-9, .fr]+\)/g, ""))) denied();
  }
  return value;
}

const LAYOUT = new Set(
  (
    "align-items background border-radius border color cursor display font-family font-size " +
    "font-style font-weight gap grid-template-columns height justify-content line-height margin-bottom margin-top " +
    "margin max-width overflow-y overflow padding position top text-align text-decoration transition width"
  ).split(" "),
);
