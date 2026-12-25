// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9530) The private names whose every use reaches a struct: a field is then a slot like any other, and a method or a
 * getter a direct call. All other private elements stay in the lists of `private-elements.ts`, which take the record of
 * the class. The analysis knows a private element by its text, `#` included, among the ordinary keys.
 *
 * Which instances are structs depends on the names, and the names on the instances. So all start as fixed, and
 * {@link PrivateNames.release} gives up those that the facts found with them do not bear out, until none is left.
 */
import type { ts } from "../../ts-api.js";
import { isStoreTarget } from "../../shared/binding-writes.js";
import { isPrivateMethod, placementOf, type PrivateElementDeclaration } from "../../shared/class-syntax.js";
import { isPrivateNameReference, privateNameDeclaration } from "../../shared/private-names.js";
import { ts as api } from "../../ts-api.js";
import { privateMethodMark } from "../analysis/object-flow/constructor-fields.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish } from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import type { SealedView } from "./sealed-facts.js";

type PrivateAccess = ts.PropertyAccessExpression & { readonly name: ts.PrivateIdentifier };

export const isPrivateAccess = (node: ts.Node): node is PrivateAccess =>
  api.isPropertyAccessExpression(node) && api.isPrivateIdentifier(node.name);

/** The one instance element that `name` refers to: none for a static one, or for a getter with a setter. */
function elementOf(name: ts.PrivateIdentifier): ts.ClassElement | undefined {
  const [element, ...others] = privateNameDeclaration(name)?.members ?? [];
  const isOne = element && others.length === 0 && placementOf(element) === "instance";
  return isOne && !api.isSetAccessorDeclaration(element) ? element : undefined;
}

export class PrivateNames {
  readonly #accesses: PrivateAccess[] = [];
  readonly #released = new Set<ts.ClassElement>();

  constructor(private readonly known: KnownTypes) {
    const visit = (node: ts.Node): void => {
      if (isPrivateAccess(node)) this.#accesses.push(node);
      // `#x in object` asks for the element itself.
      else if (isPrivateNameReference(node) && !isPrivateAccess(node.parent)) this.#release(node);
      api.forEachChild(node, visit);
    };
    for (const source of known.sources) visit(source);
  }

  readonly isFixed = (name: ts.PrivateIdentifier): boolean => {
    const element = elementOf(name);
    return element !== undefined && !this.#released.has(element);
  };

  /**
   * Whether a struct can stand for the private element of the `instance`: it is there before any code can miss it,
   * which throws.
   */
  readonly isFixedIn = (instance: AbstractObject, element: PrivateElementDeclaration): boolean => {
    const { text } = element.name;
    return this.isFixed(element.name) && instance.isAlways(isPrivateMethod(element) ? privateMethodMark(text) : text);
  };

  /** Gives up the names that `facts` do not bear out, and says whether there were any. */
  release({ accesses, calls }: Pick<SealedView, "accesses" | "calls">): boolean {
    const isBorneOut = (node: PrivateAccess): boolean => {
      const access = accesses.get(node);
      if (!access) {
        const { types, open } = this.known.expression(node.expression);
        return !open && [...types].every(isNullish);
      }
      const { receivers, getters, hasOtherReceivers } = access;
      const element = elementOf(node.name)!;
      if (hasOtherReceivers || !receivers.every(({ privateElements: own }) => own.has(element))) return false;
      if (api.isPropertyDeclaration(element)) return true;
      if (api.isGetAccessorDeclaration(element)) return getters.size === receivers.length && !isStoreTarget(node);
      const { parent } = node;
      return api.isCallExpression(parent) && parent.expression === node && calls.has(parent);
    };
    const wrong = this.#accesses.filter((node) => this.isFixed(node.name) && !isBorneOut(node));
    for (const { name } of wrong) this.#release(name);
    return wrong.length > 0;
  }

  #release(name: ts.PrivateIdentifier): void {
    const element = elementOf(name);
    if (element) this.#released.add(element);
  }
}
