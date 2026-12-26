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
import { APP, packageOf } from "../packages.js";
import { type ImportedName, parseFile } from "../parse-file.js";
import { refuseAt } from "../places.js";
import { type ContractModule, contractModule } from "./module.js";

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

interface Contract extends ContractModule {
  readonly file: string;
  /** The file of the package that it is about. */
  readonly provider: string;
  /** The generated module for each box that imports the package. */
  readonly modules: Map<string, string>;
}

/** Puts the generated modules between the files of a contract's side and the package. Other packages are not bound by it. */
export function withContracts(
  sources: Readonly<Record<string, string>>,
  { contracts: listed, boxOf = (file) => file }: ContractOptions,
): UnderContract {
  const files = { ...sources };
  const boxes = new Map<string, string>();
  const contracts = Object.entries(listed).map(
    ([provider, file]): Contract => ({
      file,
      provider,
      modules: new Map(),
      ...contractModule(sources, file, provider),
    }),
  );

  const moduleFor = ({ file, modules, sourceFor }: Contract, box: string): string => {
    const known = modules.get(box);
    if (known) return known;
    const name = `${file.replace(/(\.d)?\.[cm]?ts$/, "")}.${boxes.size}.js`;
    if (Object.hasOwn(files, name)) throw new Error(`The name ${name} is needed for the contract ${file}`);
    modules.set(box, name);
    boxes.set(name, box);
    files[name] = sourceFor(name);
    return name;
  };

  /** Another file of the package, through which the same values could come unchecked. */
  const isBeside = (file: string, { provider }: Contract): boolean =>
    boxOf(file) === boxOf(provider) || (packageOf(file) !== APP && packageOf(file) === packageOf(provider));
  const refuseUnchecked = ({ name, file }: ImportedName, by: string, within: readonly Contract[]): void => {
    const contract = within.find(({ provider }) => provider === file);
    if (contract && name && name !== "*" && !contract.promised.has(name))
      throw new Error(`${by}: ${contract.file} says nothing about ${name} of ${file}`);
    const beside = !contract && within.find((each) => isBeside(file, each));
    if (beside) throw new Error(`${by}: ${file} has no contract, and belongs to ${beside.provider}, which has one`);
  };

  for (const { file } of contracts)
    for (const { from, line } of parseFile(sources, file).imports)
      if (contracts.some((each) => from.file === each.provider || isBeside(from.file, each)))
        throw new Error(`${file}:${line}: a contract cannot rest on ${from.file}, which it or another one checks`);

  for (const [file, text] of Object.entries(sources)) {
    if (Object.values(listed).includes(file)) continue;
    const box = boxOf(file);
    const binding = contracts.filter(
      (each) => packageOf(file) === packageOf(each.file) && box !== boxOf(each.provider),
    );
    if (binding.length === 0) continue;
    refuseLateImport(file, text);
    const { source, imports } = parseFile(sources, file, (from) => {
      const contract = binding.find(({ provider }) => provider === from);
      return contract ? moduleFor(contract, box) : from;
    });
    for (const { from, line } of imports) refuseUnchecked(from, `${file}:${line}`, binding);
    files[file] = source;
  }

  for (const { file, provider, modules } of contracts) {
    if (modules.size === 0)
      throw new Error(`The contract ${file} binds nothing: no file on its side imports ${provider}`);
    delete files[file];
  }
  return { files, boxOf: (file) => boxes.get(file) ?? boxOf(file) };
}

/** What `import()` gives does not go through a contract. */
function refuseLateImport(file: string, source: string): void {
  const visit = (node: TS.Node): void => {
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      refuseAt(node, "a file that a contract is for cannot use import()");
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true));
}
