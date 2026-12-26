// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The module that a contract describes: each function calls the one of the package and checks what comes back. */
import type * as TS from "typescript";
import { ts } from "../../ts-api.js";
import { relativePath } from "../parse-file.js";
import { refuseAt } from "../places.js";
import { conditionsOf, refuseStray } from "./conditions.js";
import { NAMES, Readers } from "./readers.js";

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
  for (const file of [contract, provider])
    if (!Object.hasOwn(files, file)) throw new Error(`${file} is named with a contract and is not among the files`);
  const tree = parsed(contract, files[contract]!);
  const readers = new Readers(tree);
  const functions = new Map<string, string>();
  const imports: string[] = [];
  let conditions = 0;
  for (const node of tree.statements) {
    if (ts.isImportDeclaration(node)) imports.push(importOf(node));
    else if (ts.isFunctionDeclaration(node) && node.name && isExported(node)) {
      const name = nameOf(node.name);
      if (functions.has(name)) refuseAt(node, `a second contract for ${name}`);
      const ensured = conditionsOf(node);
      conditions += ensured.length;
      functions.set(name, checkedFunction(node, name, ensured, readers, provider));
    } else if (!ts.isInterfaceDeclaration(node) && !ts.isTypeAliasDeclaration(node)) {
      refuseAt(node, "a contract holds imports, types and exported functions");
    }
  }
  refuseStray(tree, conditions);
  const names = [...functions.keys()].map((name) => `${name} as ${inner(name)}`).join(", ");
  return {
    promised: new Set(functions.keys()),
    sourceFor: (name) =>
      [
        ...imports,
        `import { ${names} } from ${JSON.stringify(relativePath(name, provider))};`,
        ...readers.sources,
        ...functions.values(),
      ].join("\n"),
  };
}

function parsed(contract: string, text: string): TS.SourceFile {
  if (text.includes(NAMES)) throw new Error(`${contract} uses a name with ${NAMES}, which is reserved`);
  const tree = ts.createSourceFile(contract, text, ts.ScriptTarget.Latest, true);
  const [error] = (tree as unknown as { parseDiagnostics: readonly TS.Diagnostic[] }).parseDiagnostics;
  if (error) {
    const { line } = tree.getLineAndCharacterOfPosition(error.start!);
    throw new Error(`${contract}:${line + 1}: ${ts.flattenDiagnosticMessageText(error.messageText, " ")}`);
  }
  return tree;
}

/** What the generated module calls the function of the package. */
const inner = (name: string): string => `${NAMES}${name}`;

/** Names that a module cannot give, and those of the built-ins that the generated code uses. */
const TAKEN =
  /^(arguments|await|eval|implements|interface|let|package|private|protected|public|static|this|yield|Array|TypeError)$/;

function nameOf(node: TS.Node): string {
  if (!ts.isIdentifier(node) || TAKEN.test(node.text))
    return refuseAt(node, `a contract cannot use ${node.getText()} as a name`);
  return node.text;
}

/** The import as it stands: the conditions use what it gives. */
function importOf(node: TS.ImportDeclaration): string {
  const names = node.importClause?.namedBindings;
  const isPlain =
    names && ts.isNamedImports(names) && !node.importClause.name && !/^import\s+type\b/.test(node.getText());
  if (!isPlain || names.elements.some(({ isTypeOnly }) => isTypeOnly))
    return refuseAt(node, "a contract imports functions and values by name, and its types stand in it");
  names.elements.forEach(({ name }) => nameOf(name));
  return node.getText();
}

const isExported = (node: TS.FunctionDeclaration): boolean =>
  (ts.getCombinedModifierFlags(node) & (ts.ModifierFlags.Export | ts.ModifierFlags.Default)) ===
  ts.ModifierFlags.Export;

function checkedFunction(
  node: TS.FunctionDeclaration,
  name: string,
  conditions: readonly string[],
  readers: Readers,
  provider: string,
): string {
  if (node.body) refuseAt(node, "a function of a contract has no body");
  if (!node.type) return refuseAt(node, `the type of what ${name} gives is missing`);
  if (node.typeParameters) refuseAt(node, "a contract cannot check a type parameter");
  if (node.asteriskToken || ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Async)
    refuseAt(node, "a contract cannot check an async function or a generator");
  const list = parametersOf(node).join(", ");
  const broken = `${provider} broke its contract in ${name}(): `;
  const checks = conditions.map((condition) => {
    const message = `${broken}it has to ensure ${condition.replace(/\s+/g, " ")}`;
    return `  if ((${condition}\n  ) !== true) throw new TypeError(${JSON.stringify(message)});`;
  });
  return [
    `export function ${name}(${list}) {`,
    `  const result = ${readers.readerOf(node.type, "result")}(${inner(name)}(${list}), ${JSON.stringify(broken)});`,
    ...checks,
    "  return result;",
    "}",
  ].join("\n");
}

function parametersOf({ parameters }: TS.FunctionDeclaration): string[] {
  const names = parameters.map((parameter) => {
    if (parameter.initializer) refuseAt(parameter, "a parameter of a contract has no default value");
    const name = nameOf(parameter.name);
    if (name === "result") refuseAt(parameter, "a parameter cannot have the name result");
    return `${parameter.dotDotDotToken ? "..." : ""}${name}`;
  });
  const twice = parameters.find((_, index) => names.indexOf(names[index]!) !== index);
  if (twice) refuseAt(twice, "two parameters have the same name");
  return names;
}
