// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#6979 S7-d) DOM platform capability: confine an `extern_class` binding to
 * the embedder-supplied `domRoot` subtree (`buildImports(..., { domRoot })`)
 * when no compiled DOM capability runtime owns the imports. Split out of
 * `src/runtime.ts`.
 */

import type { ImportIntent } from "../index.js";

// (#6792) Members that mutate the receiver's PARENT or siblings. On a contained
// node that stays inside the fence; on domRoot itself it writes outside it, so
// the root may use only its inward mutators (append, innerHTML, "beforeend", …).
const outwardMethods = new Set(["remove", "after", "before", "replaceWith"]);
const outwardSetters = new Set(["outerHTML", "outerText"]);
const outwardPosition = /^(?:beforebegin|afterend)$/i; // insertAdjacent* position

/** Whether setting `member` of the container root writes outside it. */
export const setsOutside = (member: string): boolean => outwardSetters.has(member);

/** Whether calling `member` of the container root writes outside it. */
export function callsOutside(member: string, args: unknown[]): boolean {
  if (outwardMethods.has(member)) return true;
  if (!member.startsWith("insertAdjacent") || args.length === 0) return false;
  // The DOM gets the text that is checked here, not an object that may answer another one.
  const position = (args[0] = `${args[0]}`);
  return outwardPosition.test(position);
}

/** Reads `name` as the DOM defines it: a form's own properties give way to those of its fields' names. */
function domGetter(sample: object, name: string): (object: object) => any {
  for (let at: object | null = sample; at; at = Object.getPrototypeOf(at)) {
    const get = Object.getOwnPropertyDescriptor(at, name)?.get;
    if (get) return (object) => get.call(object);
  }
  return (object) => (object as Record<string, unknown>)[name];
}

/** (#9168) The part of a page that is `root` and what is in there, shadow trees included. */
export class DomSubtree {
  private readonly typeOf: (object: object) => number | undefined;
  readonly isDocument: boolean;
  private readonly parentOf: (node: object) => object | null;

  constructor(private readonly root: object) {
    this.typeOf = domGetter(root, "nodeType");
    this.parentOf = domGetter(root, "parentNode");
    // A Document can never be attached below another node.
    this.isDocument = this.typeOf(root) === 9;
  }

  isNode(object: object): boolean {
    try {
      return typeof this.typeOf(object) === "number";
    } catch {
      return false; // The DOM's own getter refuses what is no node.
    }
  }

  /** Whether `node` is in the part, or in a tree apart from the page, such as a new element. */
  holds(node: object): boolean {
    if (this.isDocument) return true;
    const top = this.boundary(node);
    if (top === this.root) return true;
    // Only a miss needs the tree above the mount. Either tree may have moved.
    const above = this.parent(this.root);
    return !above || top !== this.boundary(above);
  }

  /** Stop at the supplied root, or at the top of the tree outside it. */
  private boundary(node: object): object {
    while (node !== this.root) {
      const parent = this.parent(node);
      if (!parent) break;
      node = parent;
    }
    return node;
  }

  private parent(node: object): object | null | undefined {
    return this.parentOf(node) ?? (this.typeOf(node) === 11 ? (node as Partial<ShadowRoot>).host : null);
  }
}

/** Wrap an extern_class import function with DOM containment logic.
 *  Restricts DOM access to the subtree rooted at `domRoot`. */
export function wrapWithDomContainment(
  fn: Function,
  intent: ImportIntent & { type: "extern_class" },
  domRoot: Element | ShadowRoot,
): Function {
  const { className, action, member } = intent;

  // Traversal properties that could escape containment
  const traversalProps = new Set(["parentElement", "parentNode", "offsetParent"]);

  // Dangerous properties — block entirely (return null)
  const blockedProps = new Set(["ownerDocument", "baseURI", "getRootNode"]);

  const rootViolation = (verb: string) =>
    new Error(`DOM containment violation: ${verb} "${member}" on the container root would mutate outside it`);

  // Helper: check if domRoot contains an element (duck-typed for mock objects)
  function isContained(el: any): boolean {
    if (el === domRoot) return true;
    if (typeof (domRoot as any).contains === "function") {
      return (domRoot as any).contains(el);
    }
    return true; // If domRoot doesn't support contains, pass through
  }

  // Helper: check if a value is a DOM node
  function isNodeLike(v: any): boolean {
    if (v == null || typeof v !== "object") return false;
    // Prefer instanceof Node when available (browser environment)
    if (typeof Node !== "undefined") return v instanceof Node;
    // Fallback: check for nodeType (a number), the most reliable DOM indicator
    return typeof v.nodeType === "number";
  }

  // For "new" action — constructor (e.g. new Document)
  if (action === "new" && className === "Document") {
    return () => domRoot;
  }

  // For get actions
  if (action === "get" && member) {
    if (blockedProps.has(member)) {
      return (_self: any) => null;
    }
    if (traversalProps.has(member)) {
      return (self: any) => {
        const result = self[member];
        if (result == null) return result;
        if (isNodeLike(result) && !isContained(result)) return null;
        return result;
      };
    }
    // Safe property — containment check on self
    return (self: any) => {
      if (self !== domRoot && isNodeLike(self) && !isContained(self)) {
        throw new Error(`DOM containment violation: accessing "${member}" on element outside container`);
      }
      return self[member];
    };
  }

  // For set actions
  if (action === "set" && member) {
    return (self: any, v: any) => {
      if (self === domRoot && setsOutside(member)) throw rootViolation("setting");
      if (self !== domRoot && isNodeLike(self) && !isContained(self)) {
        throw new Error(`DOM containment violation: setting "${member}" on element outside container`);
      }
      self[member] = v;
    };
  }

  // For method actions
  if (action === "method" && member) {
    // Document query methods — redirect to domRoot
    if (
      (className === "Document" || className === "document") &&
      (member === "querySelector" ||
        member === "querySelectorAll" ||
        member === "getElementById" ||
        member === "getElementsByClassName" ||
        member === "getElementsByTagName")
    ) {
      return (_self: any, ...args: any[]) => (domRoot as any)[member](...args);
    }
    // createElement is safe — just creates a detached element
    if ((className === "Document" || className === "document") && member === "createElement") {
      return fn;
    }

    // Containment check on self; on the root itself, refuse the outward subset.
    return (self: any, ...args: any[]) => {
      if (self === domRoot) {
        if (callsOutside(member, args)) throw rootViolation("calling");
      } else if (isNodeLike(self) && !isContained(self)) {
        throw new Error(`DOM containment violation: calling "${member}" on element outside container`);
      }
      return self[member](...args);
    };
  }

  // Default: return original
  return fn;
}
