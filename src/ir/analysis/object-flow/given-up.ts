// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type ts from "typescript";
import { type BuildPreference, buildLimits } from "../../../shared/contracts/build-preference.js";

/** All modules of a program taken together, or one file as all of it. */
type Question = "whole program" | "file alone";

/**
 * (#10024) The questions about the texts of a program that the object flow gave up on (`mostCalls`). One compile can
 * analyse them again beside another library, with new syntax trees. Nearly all that the flow follows is the same then,
 * so it is not asked again. An answer that it might find after all would only make the program faster.
 */
export class GivenUp {
  /** After how many calls it gives up. */
  readonly mostCalls: number;
  /**
   * The functions with dynamic code that an analysis found to run, so that the next one of its kind does not leave them
   * out again. A literal `eval` that is rewritten changes the text around it, which makes that another function.
   */
  readonly dynamicCodeThatRuns = new Set<string>();
  readonly #questions: { readonly question: Question; readonly files: readonly string[] }[] = [];

  constructor(prefer?: BuildPreference) {
    this.mostCalls = buildLimits(prefer).analyzedCalls;
  }

  /** The answer of `ask` to `question` about `sources`, or undefined at once where it gave up before. */
  unless<T>(question: Question, sources: readonly ts.SourceFile[], ask: () => T | undefined): T | undefined {
    const files = sources.flatMap(({ fileName, text }) => [fileName, text]);
    if (this.#questions.some((past) => past.question === question && isSame(past.files, files))) return undefined;
    const answer = ask();
    if (answer === undefined) this.#questions.push({ question, files });
    return answer;
  }
}

const isSame = (one: readonly string[], other: readonly string[]): boolean =>
  one.length === other.length && one.every((part, index) => part === other[index]);
