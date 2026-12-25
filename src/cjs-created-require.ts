// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9551) An ES module that makes itself Node's `require`:
//
//     import { createRequire } from "node:module";
//     const require = createRequire(import.meta.url);
//     const words = require("./words.json");
//
// A call of it loads its module through the loaders of `cjs-module-loader.ts`, as a CommonJS file's `require` does.
// `createRequire` for any other place stays a call of Node's function.

import { Aborts, applyEdits, freshName, replacement, requireEdit, requireFunction } from "./cjs-module-loader.js";
import { literalArgument, type RequireCall } from "./cjs-wrapper-names.js";
import { lexicalVariableDeclarationOf, nameBoundBelow } from "./ir/analysis/ast-scope.js";
import { LOADER_EXPORT } from "./shared/contracts/cjs-loader-abi.js";
import { isNonReferenceName } from "./shared/binding-writes.js";
import { isImportMeta } from "./shared/new-target-reads.js";
import { ts } from "./ts-api.js";

/** The local names of `createRequire` that the file imports. */
function importedNames(source: ts.SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!/^(node:)?module$/.test(statement.moduleSpecifier.text) || !bindings || !ts.isNamedImports(bindings)) continue;
    for (const { name, propertyName } of bindings.elements)
      if ((propertyName ?? name).text === "createRequire") names.add(name.text);
  }
  return names;
}

const isConst = ({ name, parent }: ts.VariableDeclaration): boolean =>
  ts.isIdentifier(name) && (parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;

const isOwnAddress = (node: ts.Expression | undefined): boolean =>
  node !== undefined &&
  ts.isPropertyAccessExpression(node) &&
  node.name.text === "url" &&
  isImportMeta(node.expression);

export class CreatedRequire {
  /** The file's calls of `createRequire(import.meta.url)`. */
  private readonly creations = new Set<ts.Expression>();
  /** The calls, by a literal name, of a `const` that holds nothing but such a function. */
  private readonly requires: RequireCall[] = [];
  /** Such a function has another use, so it can be called with any name and asked for its members. */
  private isPassed = false;

  private constructor(private readonly source: ts.SourceFile) {
    const creators = importedNames(source);
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && isOwnAddress(node.arguments[0])) {
        const { text } = node.expression;
        if (creators.has(text) && !nameBoundBelow(node, text, source)) this.creations.add(node);
      }
      ts.forEachChild(node, visit);
    };
    visit(source);
    if (this.creations.size === 0) return;
    this.isPassed = [...this.creations].some(({ parent }) => !ts.isVariableDeclaration(parent) || !isConst(parent));
    this.readUses(source);
  }

  /** What `source`, an ES module, does with a `require` it creates; undefined if it creates none. */
  static of(source: ts.SourceFile): CreatedRequire | undefined {
    if (!source.text.includes("createRequire")) return undefined;
    const created = new CreatedRequire(source);
    return created.creations.size > 0 ? created : undefined;
  }

  get specifiers(): ReadonlySet<string> {
    return new Set(this.requires.map(({ specifier }) => specifier));
  }

  private readUses(node: ts.Node): void {
    if (ts.isIdentifier(node) && !isNonReferenceName(node)) {
      const made = lexicalVariableDeclarationOf(node)?.initializer;
      if (made && this.creations.has(made)) this.readUse(node);
    }
    ts.forEachChild(node, (child) => this.readUses(child));
  }

  private readUse(name: ts.Identifier): void {
    const { parent } = name;
    const specifier = ts.isCallExpression(parent) && parent.expression === name ? literalArgument(parent) : undefined;
    if (specifier === undefined) this.isPassed = true;
    else this.requires.push({ specifier, call: parent as ts.CallExpression });
  }

  /** The file's text with its calls linked. `linked`: a specifier to the one under which the file imports its loader. */
  link(linked: ReadonlyMap<string, string>): string {
    const { source, requires, isPassed } = this;
    const aborts = new Aborts(source);
    const dependency = freshName(source, "__cjs_dep");
    const loaders = new Map([...linked.keys()].map((specifier, index) => [specifier, `${dependency}${index}`]));
    const require = freshName(source, "__cjs_require");
    const uses = { requires, passesRequire: isPassed, passedSpecifiers: new Set<string>() };
    const requireText = requireFunction(require, uses, loaders, aborts);
    const members = isPassed ? `${require}.resolve = ${aborts.name("require.resolve")};\n` : "";
    const imports = [...linked].map(
      ([specifier, loader]) =>
        `import { ${LOADER_EXPORT} as ${loaders.get(specifier)!} } from ${JSON.stringify(loader)};\n`,
    );
    const edits = [
      ...[...this.creations].map((creation) => replacement(creation, require)),
      ...requires.map(({ specifier, call }) =>
        loaders.has(specifier) ? requireEdit(call, loaders.get(specifier)!) : replacement(call.expression, require),
      ),
    ];
    const text = applyEdits(source.text, edits).replace(/^#!/, "//");
    return `${imports.join("")}${[...aborts.functions.values()].join("")}${requireText}${members}${text}`;
  }
}
