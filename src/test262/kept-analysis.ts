// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { MultiTypedAST } from "../checker/index.js";
import { isLargeProgram } from "../ir/realm-library/program-parts.js";

/**
 * (#10727) The analysis of a graph that is compiled again if the first compile of the program fails. That of a large
 * program holds half a gigabyte, so another graph's analysis takes its place, and who asks again gets a new one.
 */
export class KeptAnalysis {
  #ast: MultiTypedAST | undefined;
  readonly #analyze: () => MultiTypedAST;

  constructor(analyze: () => MultiTypedAST, ast = analyze()) {
    this.#analyze = analyze;
    this.#ast = ast;
  }

  get ast(): MultiTypedAST {
    return (this.#ast ??= this.#analyze());
  }

  /** The analysis with `change`, which who asks after its release gets from an analysis of its own. */
  changed(change: (ast: MultiTypedAST) => MultiTypedAST): KeptAnalysis {
    const analyze = this.#analyze;
    return new KeptAnalysis(() => change(analyze()), change(this.ast));
  }

  /** To be called before the compile goes on with another graph of the program. */
  release(): void {
    if (this.#ast && isLargeProgram(this.#ast.sourceFiles)) this.#ast = undefined;
  }
}
