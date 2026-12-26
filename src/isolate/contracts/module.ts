// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The module that a contract describes: each function calls the one of the package and checks what comes back. */
import type * as TS from "typescript";
import { ts } from "../../ts-api.js";
import { relativePath } from "../parse-file.js";
import { NAMES, Readers, refuseAt } from "./readers.js";

export interface ContractModule {
  /** The functions that the contract is about. */
  readonly promised: ReadonlySet<string>;
  /** The source, as the file `name` next to the contract. */
  sourceFor(name: string): string;
}

export function contractModule(
  files: Readonly<Record<string, string>>,
  contract: string,
  provider: string,
): ContractModule {
  if (!Object.hasOwn(files, contract)) throw new Error(`The contract ${contract} is not among the files`);
  if (files[contract]!.includes(NAMES)) throw new Error(`${contract} uses a name with ${NAMES}, which is reserved`);
  const tree = ts.createSourceFile(contract, files[contract]!, ts.ScriptTarget.Latest, true);
  const readers = new Readers(tree, provider);
  const functions = new Map<string, string>();
  const imports: string[] = [];
  for (const node of tree.statements) {
    if (ts.isImportDeclaration(node)) imports.push(node.getText());
    else if (ts.isFunctionDeclaration(node) && node.name && isExported(node)) {
      const name = node.name.text;
      if (functions.has(name)) refuseAt(node, `a second contract for ${name}`);
      functions.set(name, checkedFunction(node, name, readers, provider));
    } else if (!ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node)) {
      refuseAt(node, "a contract holds imports, types and exported functions");
    }
  }
  const names = [...functions.keys()].map((name) => `${name} as ${inner(name)}`).join(", ");
  return {
    promised: new Set(functions.keys()),
    sourceFor: (name) =>
      [
        ...imports,
        `import { ${names} } from ${JSON.stringify(relativePath(name, provider))};`,
        ...readers.sources(),
        ...functions.values(),
      ].join("\n"),
  };
}

/** What the generated module calls the function of the package. */
const inner = (name: string): string => `${NAMES}${name}`;

const isExported = (node: TS.FunctionDeclaration): boolean =>
  (ts.getCombinedModifierFlags(node) & (ts.ModifierFlags.Export | ts.ModifierFlags.Default)) ===
  ts.ModifierFlags.Export;

function checkedFunction(node: TS.FunctionDeclaration, name: string, readers: Readers, provider: string): string {
  if (node.body) refuseAt(node, "a function of a contract has no body");
  if (!node.type) refuseAt(node, `the type of what ${name} gives is missing`);
  if (node.typeParameters) refuseAt(node, "a contract cannot check a type parameter");
  const parameters = node.parameters.map(({ name: parameter, dotDotDotToken }) => {
    if (!ts.isIdentifier(parameter) || parameter.text === "result")
      return refuseAt(parameter, "a parameter needs a name, and not the name result");
    return `${dotDotDotToken ? "..." : ""}${parameter.text}`;
  });
  const list = parameters.join(", ");
  const checks = ensured(node).map(
    (condition) =>
      `  if (!(${condition}\n  )) throw new TypeError(${JSON.stringify(`${provider} broke its contract: ${name}() has to ensure ${condition}`)});`,
  );
  return [
    `export function ${name}(${list}) {`,
    `  const result = ${readers.readerOf(node.type, `${name}()`)}(${inner(name)}(${list}));`,
    ...checks,
    "  return result;",
    "}",
  ].join("\n");
}

/** The conditions behind `@ensures`, each one expression. */
function ensured(node: TS.FunctionDeclaration): string[] {
  const tags = ts.getJSDocTags(node).filter(({ tagName }) => tagName.text === "ensures");
  return tags.map((tag) => {
    const condition = (ts.getTextOfJSDocComment(tag.comment) ?? "").replace(/\s+/g, " ").trim();
    const { statements, parseDiagnostics } = ts.createSourceFile(
      "condition.js",
      `(${condition}\n)`,
      ts.ScriptTarget.Latest,
    ) as TS.SourceFile & { parseDiagnostics: readonly unknown[] };
    const isExpression = statements.length === 1 && ts.isExpressionStatement(statements[0]!);
    if (!isExpression || parseDiagnostics.length > 0) refuseAt(tag, "@ensures needs one expression");
    return condition;
  });
}
