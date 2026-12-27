// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** A method called on `this` where only one arm of an operator runs, in a class that others extend, as in lit. */
import { itAnswersAsNode } from "./helpers/answers-as-node.js";

const program = (call: string) => `
  class Base {
    constructor() { this.seen = 0; }
    run(ask) { const answer = ${call}; return answer + ":" + this.seen; }
    tag(by) { this.seen += by; return 1; }
  }
  class Middle extends Base {}
  class Derived extends Middle { tag(by) { this.seen += 2 * by; return 2; } }
  export const base = (ask) => new Base().run(ask);
  export const middle = (ask) => new Middle().run(ask);
  export const derived = (ask) => new Derived().run(ask);`;

const ASKED = { base: [true], middle: [true], derived: [true] };
const UNASKED = { base: [false], middle: [false], derived: [false] };

itAnswersAsNode(
  ["ask && this.tag(1)", "ask || this.tag(1)", "ask ? this.tag(1) : 0"].flatMap((call) => [
    [`${call}, asked`, program(call), ASKED] as const,
    [`${call}, not asked`, program(call), UNASKED] as const,
  ]),
);
