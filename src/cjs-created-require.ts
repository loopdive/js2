// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9551) An ES module that makes itself Node's `require`:
//
//     import { createRequire } from "node:module";
//     const require = createRequire(import.meta.url);
//     const words = require("./words.json");
//
// A call of it loads its module through the loaders of `cjs-module-loader.ts`, as a CommonJS file's `require` does.
// A `require` made for another place, `createRequire("/")`, has the modules of Node; what else is found from there is not
// known here, so another name ends the program. No compiled program has `createRequire` itself: a call of it for another
// place in a file that makes its own `require` too ends the program by name.

import {
  Aborts,
  applyEdits,
  freshName,
  linkRequireCalls,
  replacement,
  requireFunction,
  type RequireUses,
} from "./cjs-module-loader.js";
import {
  memberName,
  memberUse,
  passedSpecifier,
  requireCall,
  type RequireCall,
  type UnsupportedUse,
} from "./cjs-wrapper-names.js";
import { isNodeBuiltin } from "./import-resolver.js";
import { lexicalVariableDeclarationOf, nameBoundBelow } from "./ir/analysis/ast-scope.js";
import { isNonReferenceName, isTypePosition } from "./shared/binding-writes.js";
import { isImportMeta } from "./shared/new-target-reads.js";
import { ts } from "./ts-api.js";

/** Whether the statement takes something of Node's module `module`. */
const isNodeModuleImport = ({ importClause, moduleSpecifier }: ts.ImportDeclaration): boolean =>
  importClause !== undefined && /^(node:)?module$/.test((moduleSpecifier as ts.StringLiteral).text);

/** The local names under which the file imports `createRequire`, and those of the module that has it. */
function creatorNames(source: ts.SourceFile): { functions: ReadonlySet<string>; modules: ReadonlySet<string> } {
  const functions = new Set<string>();
  const modules = new Set<string>();
  for (const statement of source.statements.filter(ts.isImportDeclaration)) {
    if (!isNodeModuleImport(statement)) continue;
    const { name: defaultName, namedBindings } = statement.importClause!;
    if (defaultName) modules.add(defaultName.text);
    if (!namedBindings) continue;
    if (ts.isNamespaceImport(namedBindings)) modules.add(namedBindings.name.text);
    else
      for (const { name, propertyName } of namedBindings.elements)
        if ((propertyName ?? name).text === "createRequire") functions.add(name.text);
  }
  return { functions, modules };
}

/** Whether the statement imports nothing but `createRequire`. */
const importsCreatorOnly = (statement: ts.Statement): boolean => {
  if (!ts.isImportDeclaration(statement) || !isNodeModuleImport(statement)) return false;
  const { name, namedBindings } = statement.importClause!;
  return (
    !name &&
    namedBindings !== undefined &&
    ts.isNamedImports(namedBindings) &&
    namedBindings.elements.every((element) => (element.propertyName ?? element.name).text === "createRequire")
  );
};

/** Whether `node` is `import.meta.url` or `import.meta.filename`. */
const isOwnAddress = (node: ts.Expression | undefined): boolean =>
  node !== undefined &&
  isImportMeta((node as ts.Expression & { expression?: ts.Expression }).expression ?? node) &&
  /^(url|filename)$/.test(memberName(node) ?? "");

/** Whether only this file's uses of the constant's name see its value. */
function isPrivateConst(node: ts.Node): boolean {
  if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name)) return false;
  const isConst = (node.parent.flags & ts.NodeFlags.BlockScoped) === ts.NodeFlags.Const;
  return isConst && !(ts.getCombinedModifierFlags(node) & ts.ModifierFlags.Export);
}

export class CreatedRequire implements RequireUses {
  /** The file's calls of `createRequire(import.meta.url)`, or where it has none, those for another place. */
  private readonly creations: ReadonlySet<ts.Expression>;
  private readonly isElsewhere: boolean;
  /** The calls, by a literal name, of such a function: of the call that makes it, or of a constant that holds it. */
  readonly requires: RequireCall[] = [];
  /** Such a function has another use, so it can be called with any name and asked for its members. */
  passesRequire = false;
  readonly passedSpecifiers = new Set<string>();
  private readonly unsupported: UnsupportedUse[] = [];
  private readonly creators: ReturnType<typeof creatorNames>;

  private constructor(private readonly source: ts.SourceFile) {
    this.creators = creatorNames(source);
    const [own, elsewhere] = this.calls();
    this.isElsewhere = own.size === 0;
    this.creations = this.isElsewhere ? elsewhere : own;
    for (const creation of this.creations) if (!isPrivateConst(creation.parent)) this.readUse(creation);
    if (this.creations.size > 0) this.readNames(source);
  }

  /** What `source`, an ES module, does with a `require` it creates; undefined if it creates none. */
  static of(source: ts.SourceFile): CreatedRequire | undefined {
    if (!source.text.includes("createRequire")) return undefined;
    const created = new CreatedRequire(source);
    return created.creations.size > 0 ? created : undefined;
  }

  /** The calls of `createRequire`: those for this file, and those for another place. */
  private calls(): readonly [own: Set<ts.Expression>, elsewhere: Set<ts.Expression>] {
    const [own, elsewhere] = [new Set<ts.Expression>(), new Set<ts.Expression>()];
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && this.isCreator(node.expression))
        (isOwnAddress(node.arguments[0]) ? own : elsewhere).add(node);
      ts.forEachChild(node, visit);
    };
    visit(this.source);
    return [own, elsewhere];
  }

  /** Whether a `require` of the file finds the module `specifier` where this file would. */
  private finds(specifier: string): boolean {
    return !this.isElsewhere || isNodeBuiltin(specifier);
  }

  /** Whether `node` is Node's `createRequire`. */
  private isCreator(node: ts.Expression): boolean {
    const { functions, modules } = this.creators;
    const isMember = ts.isPropertyAccessExpression(node) && node.name.text === "createRequire";
    const name = isMember ? node.expression : node;
    if (!ts.isIdentifier(name) || !(isMember ? modules : functions).has(name.text)) return false;
    return !nameBoundBelow(name, name.text, this.source);
  }

  private readNames(node: ts.Node): void {
    if (ts.isImportDeclaration(node) || (ts.isExportDeclaration(node) && node.moduleSpecifier)) return;
    if (ts.isExportSpecifier(node)) {
      this.readNames(node.propertyName ?? node.name);
      return;
    }
    const isName = ts.isIdentifier(node) && !isNonReferenceName(node) && !isTypePosition(node);
    if ((isName || ts.isPropertyAccessExpression(node)) && this.isCreator(node)) {
      // Code may ask for the function itself (`createRequire ? … : …`), but not call it.
      if (!this.creations.has(node.parent as ts.Expression))
        this.unsupported.push({ node, isCallee: true, what: "createRequire" });
      return;
    }
    if (isName) {
      const declaration = lexicalVariableDeclarationOf(node);
      const made = declaration?.initializer;
      if (made && this.creations.has(made) && isPrivateConst(declaration)) this.readUse(node);
    }
    const passed = passedSpecifier(node);
    if (passed !== undefined && this.finds(passed)) this.passedSpecifiers.add(passed);
    ts.forEachChild(node, (child) => this.readNames(child));
  }

  private readUse(use: ts.Expression): void {
    const call = requireCall(use);
    const member = memberName(use.parent);
    if (call && this.finds(call.specifier)) this.requires.push(call);
    else if (call) this.unsupported.push({ node: use, isCallee: true, what: "require from another place" });
    // `require.main` is undefined, as in a program whose entry is an ES module.
    else if (member === "main") return;
    else if (member !== undefined && ts.isIdentifier(use)) this.unsupported.push(memberUse(use, `require.${member}`));
    else this.passesRequire = true;
  }

  /** The file's text with its calls linked. `linked`: a specifier to the one under which the file imports its loader. */
  link(linked: ReadonlyMap<string, string>): string {
    const { source, requires } = this;
    const aborts = new Aborts(source);
    const require = freshName(source, "__cjs_require");
    const { loaders, imports, edits } = linkRequireCalls(source, requires, linked, require);
    const called = new Set<ts.Expression>(requires.map(({ call }) => call.expression));
    const text = applyEdits(source.text, [
      ...edits,
      ...[...this.creations].filter((made) => !called.has(made)).map((made) => replacement(made, require)),
      ...this.unsupported.map((use) => aborts.edit(use)),
      // Every use of the name is replaced.
      ...source.statements.filter(importsCreatorOnly).map((statement) => replacement(statement, "")),
    ]);
    const requireText = requireFunction(require, this, loaders, aborts);
    const members = this.passesRequire ? `${require}.resolve = ${aborts.name("require.resolve")};\n` : "";
    // The loaders last: ES modules are evaluated in the order of their imports, and the file's own come first.
    return `${[...aborts.functions.values()].join("")}${requireText}${members}${text}\n${imports.join("")}`;
  }
}
