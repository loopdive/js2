// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Contracts of the app with a package. A contract is a declaration file, the form in which a package describes its types
 * anyway. What the types cannot say stands behind `@ensures`, over `result` and the parameters:
 *
 *     import { count } from "./payments.js";
 *     /** @ensures result >= 0 && result <= count() * 1000 *\/
 *     export function total(): number;
 *
 * The app then imports a generated module, which calls the package and gives the app only what keeps the contract. That
 * module is ordinary source of the app's box, so contracts work with a memory for each box and with one for all.
 */
import type * as TS from "typescript";
import { ts } from "../../ts-api.js";
import { packageOf } from "../packages.js";
import { parseFile } from "../parse-file.js";
import { contractModule } from "./module.js";

export interface ContractOptions {
  /** The contract for each file of a package that has one. Both are names in the files of the program. */
  contracts: Readonly<Record<string, string>>;
  /** Names the box of a file. Without it, every file has its own. */
  boxOf?: (file: string) => string;
}

export interface UnderContract {
  readonly files: Record<string, string>;
  /** As the one given, for the generated modules too. */
  readonly boxOf: (file: string) => string;
}

/** Puts the generated modules between the files of a contract's side and the package. Other packages are not bound by it. */
export function withContracts(
  sources: Readonly<Record<string, string>>,
  { contracts, boxOf = (file) => file }: ContractOptions,
): UnderContract {
  const files = { ...sources };
  const boxes = new Map<string, string>();
  for (const [provider, contract] of Object.entries(contracts)) {
    const modules = new Map<string, string>();
    const { promised, sourceFor } = contractModule(sources, contract, provider);
    const isBound = (file: string): boolean =>
      /\.[cm]?[jt]sx?$/.test(file) &&
      !Object.values(contracts).includes(file) &&
      packageOf(file) === packageOf(contract) &&
      boxOf(file) !== boxOf(provider);
    for (const file of Object.keys(sources).filter(isBound)) {
      const imported = parseFile(sources, file).imports.filter(({ from }) => from.file === provider);
      refuseLateImport(file, sources[file]!);
      if (imported.length === 0) continue;
      const unknown = imported.find(({ from }) => from.name && from.name !== "*" && !promised.has(from.name));
      if (unknown)
        throw new Error(`${file}:${unknown.line}: ${contract} says nothing about ${unknown.from.name} of ${provider}`);
      const box = boxOf(file);
      if (!modules.has(box)) {
        const name = contract.replace(/(\.d)?\.ts$/, `.${modules.size}.js`);
        if (Object.hasOwn(files, name)) throw new Error(`The name ${name} is needed for the contract ${contract}`);
        modules.set(box, name);
        boxes.set(name, box);
        files[name] = sourceFor(name);
      }
      files[file] = parseFile(files, file, (from) => (from === provider ? modules.get(box)! : from)).source;
    }
  }
  for (const contract of Object.values(contracts)) delete files[contract];
  return { files, boxOf: (file) => boxes.get(file) ?? boxOf(file) };
}

/** What `import()` gives does not go through a contract. */
function refuseLateImport(file: string, source: string): void {
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const visit = (node: TS.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      throw new Error(`${file}:${lineOf(node)}: a file that a contract is for cannot use import()`);
    ts.forEachChild(node, visit);
  };
  visit(tree);
}

const lineOf = (node: TS.Node): number => node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1;
