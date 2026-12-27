// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9925) The least fixpoint of yes/no questions whose answers rest on each other, as `leastFixpoint` finds it, for
 * questions that have numbers and are all asked at once. A question counts as "no" until its answer is a "yes", which
 * asks everyone again who read it as "no". So a cycle answers "yes" only where a reason enters it from outside.
 */
const NONE = -1;

export abstract class NumberedQuestions {
  /** 1 for "yes". */
  readonly #answers: Uint8Array;
  readonly #isMet: Uint8Array;
  readonly #isWaiting: Uint8Array;
  readonly #waiting: number[] = [];
  /** Who read each question as "no": the first entry of its list, or `NONE`. An entry is a reader and the next entry. */
  readonly #readers: Int32Array;
  readonly #entries: number[] = [];
  #answering = NONE;

  constructor(count: number) {
    this.#answers = new Uint8Array(count);
    this.#isMet = new Uint8Array(count);
    this.#isWaiting = new Uint8Array(count);
    this.#readers = new Int32Array(count).fill(NONE);
  }

  /**
   * Must be monotone: a "yes" to one question never turns the "yes" to another one into a "no". It may be asked several
   * times and keeps nothing that it derived from another answer, which may not be settled.
   */
  protected abstract answer(question: number): boolean;

  /** Has the question answered by the next `settle`. */
  protected ask(question: number): void {
    if (this.#isMet[question]) return;
    this.#isMet[question] = 1;
    this.#wait(question);
  }

  /** Answers all that was asked, and what those answers rest on. */
  protected settle(): void {
    for (let question = this.#waiting.pop(); question !== undefined; question = this.#waiting.pop()) {
      this.#isWaiting[question] = 0;
      this.#answering = question;
      if (this.answer(question)) this.#agree(question);
    }
    this.#answering = NONE;
  }

  /** The answer to a question that was asked, or what it is so far while others are answered. */
  protected isYes(question: number): boolean {
    if (this.#answers[question]) return true;
    if (this.#answering === NONE) return false;
    this.ask(question);
    const first = this.#readers[question]!;
    if (first !== NONE && this.#entries[first] === this.#answering) return false;
    this.#readers[question] = this.#entries.push(this.#answering, first) - 2;
    return false;
  }

  #wait(question: number): void {
    if (this.#isWaiting[question] || this.#answers[question]) return;
    this.#isWaiting[question] = 1;
    this.#waiting.push(question);
  }

  #agree(question: number): void {
    this.#answers[question] = 1;
    for (let entry = this.#readers[question]!; entry !== NONE; entry = this.#entries[entry + 1]!)
      this.#wait(this.#entries[entry]!);
    this.#readers[question] = NONE;
  }
}
