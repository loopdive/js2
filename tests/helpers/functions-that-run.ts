// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9943) Compares what the analysis of the whole program says never runs with what runs in Node. */
import { runInNewContext } from "node:vm";
import { analyzeMultiSource } from "../../src/checker/index.js";
import { knownTypes } from "../../src/ir/analysis/object-flow/known-types.js";
import { ts } from "../../src/ts-api.js";

type WithBody = ts.FunctionLikeDeclaration & { readonly body: ts.Node };

function neverRunning(source: string): WithBody[] {
  const { entryFile, checker } = analyzeMultiSource({ "./a.js": source }, "./a.js", undefined, { allowJs: true });
  const { flow } = knownTypes(entryFile, checker, { isCompiled: true, isScript: true })!;
  const found: WithBody[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) && "body" in node && node.body && !flow.functions.isEverReached(node))
      found.push(node as WithBody);
    ts.forEachChild(node, visit);
  };
  visit(entryFile);
  return found;
}

const isDirective = (statement: ts.Statement): boolean =>
  ts.isExpressionStatement(statement) && ts.isStringLiteral(statement.expression);

/** Behind the directives, which mean nothing after another statement. */
function startOf(body: ts.Block): number {
  const first = body.statements.findIndex((statement) => !isDirective(statement));
  const directives = first < 0 ? body.statements : body.statements.slice(0, first);
  return directives.at(-1)?.end ?? body.getStart() + 1;
}

/** `source` with a call of `mark` at the start of each of these functions. */
function marked(source: string, functions: readonly WithBody[]): string {
  const inserts = functions.flatMap(({ body }, index): [number, string][] =>
    ts.isBlock(body)
      ? [[startOf(body), `;mark(${index});`]]
      : [
          [body.getStart(), `(mark(${index}),`],
          [body.end, ")"],
        ],
  );
  inserts.sort(([a], [b]) => b - a);
  return inserts.reduce((text, [at, insert]) => text.slice(0, at) + insert + text.slice(at), source);
}

/** The functions that run in Node although the analysis says that nothing runs them, and how often `ran` was called. */
export async function comparedWithNode(statements: string): Promise<{ wrong: string[]; calls: number }> {
  // A function around the program hides its names from the global object.
  const source = `(async function () { ${statements}\n})();`;
  const functions = neverRunning(source);
  const wrong = new Set<string>();
  let calls = 0;
  const mark = (index: number): void => void wrong.add(functions[index]!.getText());
  await runInNewContext(marked(source, functions), { mark, ran: () => void calls++ });
  return { wrong: [...wrong], calls };
}
