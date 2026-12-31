// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#6979) What of a page belongs to the program's element, and what reaches out of it. */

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

  /** Strict membership never grants a different tree just because it is detached. */
  contains(node: object): boolean {
    return this.boundary(node) === this.root;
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
