// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9551) An ES module that makes itself Node's `require`:
//
//     import { createRequire } from "node:module";
//     const require = createRequire(import.meta.url);
//     const words = require("./words.json");
//
// A call of it loads its module through the loaders of `cjs-module-loader.ts`, as a CommonJS file's `require` does.
// Commands with other, bounded guest addresses use the same lazy loaders via resolve/cjs-require-factory.ts.

import {
  Aborts,
  applyEdits,
  freshName,
  linkRequireCalls,
  replacement,
  requireFunction,
  type RequireUses,
  type CommonJsLinks,
  wrapperEdits,
} from "./cjs-module-loader.js";
import {
  isComputedCall,
  memberName,
  memberUse,
  passedSpecifier,
  requireCall,
  type RequireCall,
  type UnsupportedUse,
} from "./cjs-wrapper-names.js";
import { lexicalVariableDeclarationOf, nameBoundBelow } from "../../ir/analysis/ast-scope.js";
import { isNonReferenceName, isTypePosition, isStoreTarget, isDeleteOperand } from "../../shared/binding-writes.js";
import { isImportMeta } from "../../shared/new-target-reads.js";
import { ts } from "../../ts-api.js";

/** The local names under which the file imports `createRequire`, and those of the module that has it. */
export function creatorNames(source: ts.SourceFile) {
  const functions = new Set<string>();
  const modules = new Map<string, ts.ImportDeclaration>();
  const imports = new Set<ts.ImportDeclaration>();
  for (const node of source.statements.filter(ts.isImportDeclaration)) {
    const { importClause, moduleSpecifier } = node;
    if (!importClause || !/^(node:)?module$/.test((moduleSpecifier as ts.StringLiteral).text)) continue;
    const { name, namedBindings } = importClause;
    if (name) modules.set(name.text, node);
    if (name || namedBindings) imports.add(node);
    if (!namedBindings) continue;
    if (ts.isNamespaceImport(namedBindings)) modules.set(namedBindings.name.text, node);
    else {
      if (!namedBindings.elements.length) imports.delete(node);
      for (const { name, propertyName } of namedBindings.elements) {
        if ((propertyName ?? name).text === "createRequire") functions.add(name.text);
        else imports.delete(node);
      }
    }
  }
  return { functions, modules, imports };
}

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
  /** The file's calls of `createRequire(import.meta.url)`. */
  private readonly creations = new Set<ts.Expression>();
  /** The calls, by a literal name, of such a function: of the call that makes it, or of a constant that holds it. */
  readonly requires: RequireCall[] = [];
  readonly computed: ts.CallExpression[] = [];
  /** Such a function has another use, so it can be called with any name and asked for its members. */
  escapes = false;
  get passesRequire(): boolean {
    return this.escapes || this.computed.length > 0;
  }
  readonly passedSpecifiers = new Set<string>();
  readonly unsupported: UnsupportedUse[] = [];
  private readonly creators: ReturnType<typeof creatorNames>;

  private constructor(private readonly source: ts.SourceFile) {
    this.creators = creatorNames(source);
    this.readCreations();
    for (const creation of this.creations) if (!isPrivateConst(creation.parent)) this.readUse(creation);
    if (this.creations.size > 0) this.readNames(source);
  }

  /** What `source`, an ES module, does with a `require` it creates; undefined if it creates none. */
  static of(source: ts.SourceFile): CreatedRequire | undefined {
    if (!source.text.includes("createRequire")) return undefined;
    const created = new CreatedRequire(source);
    return created.creations.size > 0 ? created : undefined;
  }

  private readCreations(): void {
    const visit = (node: ts.Node): void => {
      if (ts.isCallExpression(node) && isOwnAddress(node.arguments[0]) && this.isCreator(node.expression))
        this.creations.add(node);
      ts.forEachChild(node, visit);
    };
    visit(this.source);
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
    if (
      ts.isPropertyAccessExpression(node) &&
      isImportMeta(node.expression) &&
      (node.name.text === "filename" || node.name.text === "dirname") &&
      !this.creations.has(node.parent as ts.Expression) &&
      !isStoreTarget(node) &&
      !isDeleteOperand(node)
    ) {
      this.unsupported.push({ node, what: "__" + node.name.text, isCallee: false });
      return;
    }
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
      const moduleImport = this.creators.modules.get(node.text);
      if (moduleImport) this.creators.imports.delete(moduleImport);
      const declaration = lexicalVariableDeclarationOf(node);
      const made = declaration?.initializer;
      if (made && this.creations.has(made) && isPrivateConst(declaration)) this.readUse(node);
    }
    const passed = passedSpecifier(node);
    if (passed !== undefined) this.passedSpecifiers.add(passed);
    ts.forEachChild(node, (child) => this.readNames(child));
  }

  private readUse(use: ts.Expression): void {
    const call = requireCall(use);
    const member = memberName(use.parent);
    if (call) this.requires.push(call);
    // `require.main` is undefined, as in a program whose entry is an ES module.
    else if (member === "main") return;
    else if (member !== undefined && ts.isIdentifier(use)) this.unsupported.push(memberUse(use, `require.${member}`));
    else {
      if (ts.isIdentifier(use) && isComputedCall(use)) this.computed.push(use.parent);
      else this.escapes = true;
    }
  }

  /** The file's text with its calls linked. `linked`: a specifier to the one under which the file imports its loader. */
  link(linked: ReadonlyMap<string, string>, paths?: CommonJsLinks["paths"], cache?: CommonJsLinks["cache"]): string {
    const { source, requires } = this;
    const aborts = new Aborts(source);
    const require = freshName(source, "__cjs_require");
    const { loaders, imports, edits } = linkRequireCalls(source, requires, linked, require, cache);
    const called = new Set<ts.Expression>(requires.map(({ call }) => call.expression));
    // A linked creator needs no runtime import. Mixed imports and other namespace uses remain.
    if (paths || !this.unsupported.some(({ what }) => what === "createRequire"))
      for (const statement of this.creators.imports) edits.push(replacement(statement, ""));
    const text = applyEdits(source.text, [
      ...edits,
      ...[...this.creations].filter((made) => !called.has(made)).map((made) => replacement(made, require)),
      ...wrapperEdits(this, paths, aborts, cache),
    ]);
    const requireText = (cache?.createdOwner() ?? "") + requireFunction(require, this, loaders, aborts, false, cache);
    const members = this.passesRequire ? `${require}.resolve = ${aborts.name("require.resolve")};\n` : "";
    // The loaders last: ES modules are evaluated in the order of their imports, and the file's own come first.
    return `${[...aborts.functions.values()].join("")}${requireText}${members}${text}\n${imports.join("")}`;
  }
}
