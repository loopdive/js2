// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9551) An ES module that makes itself Node's `require`:
//
//     import { createRequire } from "node:module";
//     const require = createRequire(import.meta.url);
//     const words = require("./words.json");
//
// A call of it loads its module through the loaders of `cjs-module-loader.ts`, as a CommonJS file's `require` does.
// For another place than the file's own the graph links nothing: the program gets a `require` there too, and a call of
// that one ends the program by name.

import {
  Aborts,
  applyEdits,
  freshName,
  linkRequireCalls,
  replacement,
  requireFunction,
  wrapperEdits,
  type CommonJsLinks,
  type RequireUses,
} from "./cjs-module-loader.js";
import {
  isCalled,
  memberName,
  memberUse,
  passedSpecifier,
  requireCall,
  type RequireCall,
  type UnsupportedUse,
} from "./cjs-wrapper-names.js";
import { lexicalVariableDeclarationOf, nameBoundBelow } from "./ir/analysis/ast-scope.js";
import { isNonReferenceName, isTypePosition } from "./shared/binding-writes.js";
import { isImportMeta } from "./shared/new-target-reads.js";
import { ts } from "./ts-api.js";

/** The local names under which the file imports `createRequire`, and those of the module that has it. */
function creatorNames(source: ts.SourceFile): { functions: ReadonlySet<string>; modules: ReadonlySet<string> } {
  const functions = new Set<string>();
  const modules = new Set<string>();
  for (const { importClause, moduleSpecifier } of source.statements.filter(ts.isImportDeclaration)) {
    if (!importClause || !/^(node:)?module$/.test((moduleSpecifier as ts.StringLiteral).text)) continue;
    const { name: defaultName, namedBindings } = importClause;
    if (defaultName) modules.add(defaultName.text);
    if (!namedBindings) continue;
    if (ts.isNamespaceImport(namedBindings)) modules.add(namedBindings.name.text);
    else
      for (const { name, propertyName } of namedBindings.elements)
        if ((propertyName ?? name).text === "createRequire") functions.add(name.text);
  }
  return { functions, modules };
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
  /** The names of `createRequire` in its calls for another place. */
  private readonly elsewhere = new Set<ts.Expression>();
  /** The calls, by a literal name, of such a function: of the call that makes it, or of a constant that holds it. */
  readonly requires: RequireCall[] = [];
  /** Such a function has another use, so it can be called with any name and asked for its members. */
  passesRequire = false;
  holdsRequire = false;
  readonly passedSpecifiers = new Set<string>();
  readonly unsupported: UnsupportedUse[] = [];
  private readonly creators: ReturnType<typeof creatorNames>;

  private constructor(private readonly source: ts.SourceFile) {
    this.creators = creatorNames(source);
    this.readCreations();
    for (const creation of this.creations) if (!isPrivateConst(creation.parent)) this.readUse(creation);
    this.readNames(source);
  }

  /** What `source`, an ES module, does with a `require` it creates; undefined if it creates none. */
  static of(source: ts.SourceFile): CreatedRequire | undefined {
    if (!source.text.includes("createRequire")) return undefined;
    const created = new CreatedRequire(source);
    return created.creations.size > 0 || created.elsewhere.size > 0 ? created : undefined;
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
    if (ts.isExportSpecifier(node)) {
      this.readNames(node.propertyName ?? node.name);
      return;
    }
    const isName = ts.isIdentifier(node) && !isNonReferenceName(node) && !isTypePosition(node);
    if ((isName || ts.isPropertyAccessExpression(node)) && this.isCreator(node)) {
      if (this.creations.has(node.parent as ts.Expression)) return;
      if (isCalled(node)) this.elsewhere.add(node);
      // Code may ask for the function itself (`createRequire ? … : …`), but not call it.
      else this.unsupported.push({ node, isCallee: true, what: "createRequire" });
      return;
    }
    if (isName) {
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
    const ofMember = member === undefined ? undefined : memberUse(use, `require.${member}`);
    if (call) this.requires.push(call);
    // `require.main` is undefined, as in a program whose entry is an ES module.
    else if (member === "main") return;
    // `const { resolve } = createRequire(…)` and `createRequire(…).resolve` end no program that only holds the function.
    else if (ofMember && (ofMember.isCallee || ts.isIdentifier(use))) this.unsupported.push(ofMember);
    else {
      this.passesRequire = true;
      this.holdsRequire ||= !isCalled(use);
    }
  }

  /** The file's text with its calls linked. */
  link(links: CommonJsLinks): string {
    const { source, requires } = this;
    const { linked, paths } = links;
    const aborts = new Aborts(source, links);
    const require = freshName(source, "__cjs_require");
    const { loaders, imports, edits } = linkRequireCalls(source, requires, linked, require);
    const uses = [...edits, ...wrapperEdits(this, paths, aborts)];
    const elsewhere = freshName(source, "__cjs_require_elsewhere");
    const made = [
      ...[...this.creations].map((creation) => replacement(creation, require)),
      ...[...this.elsewhere].map((creator) => replacement(creator, elsewhere)),
    ];
    const isLeft = ({ start, end }: (typeof made)[number]) => !uses.some((use) => use.start <= start && end <= use.end);
    const text = applyEdits(source.text, [...uses, ...made.filter(isLeft)]);
    const resolver = (of: string): string => `${of}.resolve = ${aborts.name("require.resolve")};\n`;
    const requireText = this.creations.size > 0 ? requireFunction(require, this, loaders, aborts) : "";
    const members = this.passesRequire ? resolver(require) : "";
    const elsewhereText =
      this.elsewhere.size > 0
        ? `function ${elsewhere}() {\n  const require = (id) => ${aborts.name("createRequire")}(id);\n  ${resolver("require")}  return require;\n}\n`
        : "";
    // The loaders last: ES modules are evaluated in the order of their imports, and the file's own come first.
    return `${[...aborts.functions.values()].join("")}${requireText}${members}${elsewhereText}${text}\n${imports.join("")}`;
  }
}
