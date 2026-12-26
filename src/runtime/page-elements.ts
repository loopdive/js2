// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9613) The classes of a program that are custom elements of its page. `ir-option/page-classes.ts` describes them. */
import type { Holder } from "./page-values.js";

export interface ElementDescription {
  /** The page's class that the program's extends. */
  readonly base: string;
  /** Runs the program's constructor for an element. */
  readonly make: (element: object) => void;
  readonly reactions: Readonly<Record<string, Function>>;
  readonly observed: readonly string[];
  readonly forForms: boolean;
}

export class ProgramElements {
  /** By the number of the program's class. */
  private readonly classes = new Map<number, new () => Holder>();
  /** Whether the program's constructor runs already and waits for its element. */
  private isAsked = false;

  /** The page's class for the program's class `type`, the same one each time, so that the page refuses to define it twice. */
  classFor(type: number, window: Holder, { base, make, reactions, observed, forForms }: ElementDescription): Function {
    const known = this.classes.get(type);
    if (known) return known;
    const takeAsk = (): boolean => {
      const isAsked = this.isAsked;
      this.isAsked = false;
      return isAsked;
    };
    const Base = window[base] as new () => Holder;
    const made = class extends Base {
      static readonly observedAttributes = observed;
      static readonly formAssociated = forForms;
      constructor() {
        super();
        if (!takeAsk()) make(this);
      }
    };
    Object.assign(made.prototype, reactions);
    this.classes.set(type, made);
    return made;
  }

  /** An element for the program's constructor that asks for one. */
  make(type: number): Holder {
    const made = this.classes.get(type);
    if (!made) throw new TypeError("Illegal constructor");
    this.isAsked = true;
    try {
      return new made();
    } finally {
      this.isAsked = false;
    }
  }
}
