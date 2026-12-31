// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { expect } from "vitest";
import { nodeExports } from "./both-answers.js";
import { exportsOfTwoFiles, importing } from "./two-files.js";

type Answers = Record<string, (...args: unknown[]) => unknown>;

/**
 * The exports of a program that reads `names` from another module, `packageSource`.
 * Every call also asks Node, which has to give the same answer.
 */
export async function programOnPackage(packageSource: string, source: string, names = "NS"): Promise<Answers> {
  const js2 = await exportsOfTwoFiles(packageSource, names, source);
  const node = nodeExports(importing(names, source), { "./provider": packageSource });
  const ask = (name: string) => {
    return (...args: unknown[]) => {
      const answer = js2[name]!(...args);
      expect(answer, name).toEqual(node[name]!(...args));
      return answer;
    };
  };
  return Object.fromEntries(Object.keys(node).map((name) => [name, ask(name)]));
}

/** The text of each expression, or `!` and the message of what it throws, in a program on `packageSource`. */
export async function textsOnPackage(
  packageSource: string,
  declarations: string,
  expressions: readonly string[],
): Promise<string[]> {
  const functions = expressions.map((expression, index) => {
    const text = `try { return "" + (${expression}); } catch (e) { return "!" + (e && e.message ? e.message : e); }`;
    return `export function answer${index}() { ${text} }`;
  });
  const program = await programOnPackage(packageSource, [declarations, ...functions].join("\n"));
  return expressions.map((_, index) => program[`answer${index}`]!() as string);
}

/** The text of one expression, as `textsOnPackage` gives it. */
export async function textOnPackage(packageSource: string, expression: string): Promise<string> {
  return (await textsOnPackage(packageSource, "", [expression]))[0]!;
}

/** What `textsOnPackage` gives for a program that needs no package. */
export function textsOf(expressions: readonly string[], declarations = ""): Promise<string[]> {
  return textsOnPackage("export const NS = undefined;", declarations, expressions);
}

/** The text of one expression in a program that needs no package. */
export async function textOf(expression: string, declarations = ""): Promise<string> {
  return (await textsOf([expression], declarations))[0]!;
}
