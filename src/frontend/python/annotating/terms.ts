// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What is known of the types of a program without annotations: terms with open places, which `unify` fills. */
import type { Annotation, Node } from "../syntax.js";

export type ScalarName = "int" | "float" | "bool" | "str";

/** A type that nothing has told yet. */
export class Open {
  term: Term | undefined;
  /** Arithmetic uses it, so it is an `int` or a `float`. */
  isNumber = false;
  /** None gets there too. */
  isOptional = false;
}

export type Term =
  | Open
  | { readonly kind: "scalar"; readonly name: ScalarName }
  | { readonly kind: "list"; readonly element: Term }
  | { readonly kind: "tuple"; readonly elements: readonly Term[] }
  | { readonly kind: "instance"; readonly name: string }
  /** A declared type that no rule looks into. */
  | { readonly kind: "declared"; readonly annotation: Annotation };

const scalar = (name: ScalarName): Term => ({ kind: "scalar", name });
export const INT = scalar("int");
export const FLOAT = scalar("float");
export const BOOL = scalar("bool");
export const STR = scalar("str");
export const listOf = (element: Term): Term => ({ kind: "list", element });

/** The last place that `term` leads to. */
export function resolve(term: Term): Term {
  let last = term;
  while (last instanceof Open && last.term) last = last.term;
  return last;
}

export const isOpen = (term: Term): boolean => resolve(term) instanceof Open;

export function isScalar(term: Term, ...names: readonly ScalarName[]): boolean {
  const last = resolve(term);
  return !(last instanceof Open) && last.kind === "scalar" && names.includes(last.name);
}

export const isKnownNumber = (term: Term): boolean => isScalar(term, "int", "float", "bool");

/** What the elements of the list `term` are. */
export function elementOf(term: Term): Term | undefined {
  const last = resolve(term);
  return !(last instanceof Open) && last.kind === "list" ? last.element : undefined;
}

/** Whether `term` is a number, though maybe not yet which kind. */
export function isNumber(term: Term): boolean {
  const last = resolve(term);
  return last instanceof Open ? last.isNumber : isKnownNumber(last);
}

export function markNumber(term: Term): void {
  const last = resolve(term);
  if (last instanceof Open) last.isNumber = true;
}

export function markOptional(term: Term): void {
  if (term instanceof Open) term.isOptional = true;
}

/**
 * Say that both are the same type. Two that differ stay as they are: the typed translation, which checks everything
 * again, refuses the place.
 */
export function unify(one: Term, other: Term): void {
  const [a, b] = [resolve(one), resolve(other)];
  if (a === b) return;
  if (a instanceof Open) {
    if (b instanceof Open) {
      b.isNumber ||= a.isNumber;
      b.isOptional ||= a.isOptional;
    }
    if (!contains(b, a)) a.term = b;
  } else if (b instanceof Open) unify(b, a);
  else if (a.kind === "list" && b.kind === "list") unify(a.element, b.element);
  else if (a.kind === "tuple" && b.kind === "tuple" && a.elements.length === b.elements.length)
    a.elements.forEach((element, index) => unify(element, b.elements[index]!));
}

function contains(term: Term, open: Open): boolean {
  const last = resolve(term);
  if (last instanceof Open) return last === open;
  if (last.kind === "list") return contains(last.element, open);
  return last.kind === "tuple" && last.elements.some((element) => contains(element, open));
}

export function termOf(annotation: Annotation): Term {
  switch (annotation.kind) {
    case "quoted":
      return termOf(annotation.type);
    case "list":
      return listOf(termOf(annotation.element));
    case "tuple":
      if (annotation.isLong) return { kind: "declared", annotation };
      return { kind: "tuple", elements: annotation.elements.map(termOf) };
    case "optional": {
      const term = new Open();
      term.term = termOf(annotation.type);
      term.isOptional = true;
      return term;
    }
    case "name":
      if (["int", "float", "bool", "str"].includes(annotation.name)) return scalar(annotation.name as ScalarName);
      return annotation.name === "Any" ? { kind: "declared", annotation } : { kind: "instance", name: annotation.name };
    default:
      return { kind: "declared", annotation };
  }
}

/** The annotation for `term` at `at`; undefined if a part of it is open. Python would not evaluate it. */
export function annotationOf(term: Term, at: Node): Annotation | undefined {
  const type = typeText(term, at);
  return type && { kind: "quoted", type, position: at.position };
}

function typeText(term: Term, at: Node): Annotation | undefined {
  const { position } = at;
  let isOptional = false;
  let last = term;
  for (; last instanceof Open; last = last.term) {
    isOptional ||= last.isOptional;
    if (!last.term) return undefined;
  }
  const type = plainType(last, at);
  return type && isOptional ? { kind: "optional", type, position } : type;
}

function plainType(term: Exclude<Term, Open>, at: Node): Annotation | undefined {
  const { position } = at;
  switch (term.kind) {
    case "scalar":
    case "instance":
      return { kind: "name", name: term.name, position };
    case "list": {
      const element = typeText(term.element, at);
      return element && { kind: "list", element, position };
    }
    case "tuple": {
      const elements = term.elements.flatMap((element) => typeText(element, at) ?? []);
      return elements.length === term.elements.length ? { kind: "tuple", elements, position } : undefined;
    }
    case "declared":
      return term.annotation;
  }
}
