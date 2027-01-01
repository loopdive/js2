// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the operations of Python say about the types of their operands and results. */
import {
  BOOL,
  elementOf,
  FLOAT,
  INT,
  isKnownNumber,
  isNumber,
  isOpen,
  isScalar,
  listOf,
  markNumber,
  Open,
  STR,
  type Term,
  unify,
} from "./terms.js";
import { type ArithmeticOperator, isBitOperator } from "../syntax.js";

/** Asked again until it answers true: nothing it could still tell depends on what is open. */
type Rule = () => boolean;

export class Rules {
  private waiting: Rule[] = [];
  /** What is iterated or indexed: a list, if nothing says otherwise. */
  private readonly sequences: { readonly sequence: Term; readonly element: Term }[] = [];
  /** Every open place that a rule may have found to be a number. */
  private readonly places: Open[] = [];

  open(): Open {
    const open = new Open();
    this.places.push(open);
    return open;
  }

  /** Fill all places that the rules and the defaults can fill. */
  solve(): void {
    do this.settle();
    while (this.assumeFloat() || this.assumeLists());
  }

  private settle(): void {
    let seen: string;
    do {
      seen = this.progress();
      this.waiting = this.waiting.filter((rule) => !rule());
    } while (seen !== this.progress());
  }

  /** Changes with everything that a rule finds out. */
  private progress(): string {
    const count = (is: (place: Open) => boolean): number => this.places.filter(is).length;
    return `${this.waiting.length} ${count(({ term }) => !!term)} ${count((place) => place.isNumber)}`;
  }

  /** A number that no code asks to be whole is a `float`, as every number of TypeScript. */
  private assumeFloat(): boolean {
    const numbers = this.places.filter((place) => !place.term && place.isNumber);
    for (const place of numbers) unify(place, FLOAT);
    return numbers.length > 0;
  }

  /** Elements that are texts can be those of a text, so they tell nothing. */
  private assumeLists(): boolean {
    const isList = ({ sequence, element }: (typeof this.sequences)[number]): boolean =>
      isOpen(sequence) && !isOpen(element) && !isScalar(element, "str");
    const found = this.sequences.filter(isList);
    for (const { sequence, element } of found) unify(sequence, listOf(element));
    return found.length > 0;
  }

  /** The elements that a loop over `sequence` or an index gives. */
  elementOf(sequence: Term): Term {
    const element = this.open();
    this.sequences.push({ sequence, element });
    this.waiting.push(() => {
      if (isOpen(sequence)) return false;
      const known = isScalar(sequence, "str") ? STR : elementOf(sequence);
      if (known) unify(element, known);
      return true;
    });
    return element;
  }

  arithmetic(operator: ArithmeticOperator, left: Term, right: Term): Term {
    if (operator === "/") {
      markNumber(left);
      markNumber(right);
      return FLOAT;
    }
    const result = this.open();
    this.waiting.push(() => operate(operator, left, right, result));
    return result;
  }

  /** Two values that an order compares: both numbers or both texts. */
  comparable(left: Term, right: Term): void {
    this.waiting.push(() => {
      for (const [one, other] of [
        [left, right],
        [right, left],
      ] as const) {
        if (isNumber(one)) markNumber(other);
        if (isScalar(one, "str") && isOpen(other)) unify(other, STR);
      }
      return !isOpen(left) && !isOpen(right);
    });
  }

  /** A variable gets another value. An `int` does not make the value one: that could be a sum of any numbers. */
  assignAgain(variable: Term, value: Term): void {
    this.waiting.push(() => {
      if (isScalar(variable, "int")) markNumber(value);
      else if (isOpen(variable) && isOpen(value)) return false;
      else unify(variable, value);
      return true;
    });
  }
}

/** Whether `left operator right` with the type `result` has told all it can. */
function operate(operator: ArithmeticOperator, left: Term, right: Term, result: Term): boolean {
  const both = [left, right];
  const sequence = both.find((term) => isScalar(term, "str") || elementOf(term));
  if (sequence) {
    if (operator === "+") both.forEach((term) => unify(term, sequence));
    if (operator === "*") both.filter(isOpen).forEach((term) => unify(term, INT));
    if (operator === "+" || operator === "*" || (operator === "%" && sequence === left)) unify(result, sequence);
    return true;
  }
  if (isBitOperator(operator)) {
    if (both.every((term) => isScalar(term, "bool"))) unify(result, BOOL);
    else if (both.some((term) => isScalar(term, "int"))) [...both, result].forEach((term) => unify(term, INT));
    return !both.some(isOpen);
  }
  // Two values of which nothing is known can be added if they are texts or lists too.
  if (operator !== "+" || [...both, result].some(isNumber)) [...both, result].forEach(markNumber);
  if (both.some((term) => isScalar(term, "float"))) unify(result, FLOAT);
  else if (both.every(isKnownNumber)) {
    // A power of whole numbers can be a fraction.
    if (operator !== "**") unify(result, INT);
  } else {
    if (!isScalar(result, "int") || operator === "**") return false;
    both.filter(isOpen).forEach((term) => unify(term, INT));
  }
  return !both.some(isOpen);
}
