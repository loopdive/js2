// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { hasLoneSurrogate } from "../../shared/contracts/string-surrogate.js";
import { ts } from "../../ts-api.js";
import type { RegisterCheck } from "./required-syntax.js";

/** (#8894) The names of an import or export declaration that the parser takes and the language does not. */
export function registerModuleNameChecks(on: RegisterCheck): void {
  // ES spec (WithClauseToAttributes): a SyntaxError if two entries have the same key, by its string value.
  on([ts.SyntaxKind.ImportAttributes], (ctx, node) => {
    if (!ts.isImportAttributes(node)) return;
    const keys = new Set<string>();
    for (const { name } of node.elements) {
      if (keys.has(name.text)) ctx.addError(name, `Duplicate import attribute '${name.text}'`);
      keys.add(name.text);
    }
  });

  // The deferred-imports proposal: ImportClause : `defer` NameSpaceImport.
  on([ts.SyntaxKind.ImportClause], (ctx, node) => {
    const { phaseModifier, name, namedBindings } = node as ts.ImportClause;
    if (
      phaseModifier === ts.SyntaxKind.DeferKeyword &&
      (name || !namedBindings || !ts.isNamespaceImport(namedBindings))
    )
      ctx.addError(node, "A deferred import takes a namespace only: import defer * as name");
  });

  // ES spec: a BindingIdentifier or IdentifierReference is no reserved word, and in a module no `await`. The parser
  // accepts one spelled with an escape: `import { x as aw\u0061it }`, `export { cl\u0061ss as q }`.
  on(
    [
      ts.SyntaxKind.ExportSpecifier,
      ts.SyntaxKind.ImportSpecifier,
      ts.SyntaxKind.ImportClause,
      ts.SyntaxKind.NamespaceImport,
    ],
    (ctx, node) => {
      const name = ts.isExportSpecifier(node)
        ? !node.parent.parent.moduleSpecifier && (node.propertyName ?? node.name)
        : (node as ts.ImportSpecifier | ts.ImportClause | ts.NamespaceImport).name;
      if (!name || !ts.isIdentifier(name)) return;
      const word = ts.identifierToKeywordKind(name) ?? ts.SyntaxKind.Unknown;
      const reserved = word >= ts.SyntaxKind.FirstReservedWord && word <= ts.SyntaxKind.LastReservedWord;
      if (reserved || word === ts.SyntaxKind.AwaitKeyword)
        ctx.addError(name, `'${name.text}' is a reserved word and may not name a binding`);
    },
  );

  // ES spec (ModuleExportName : StringLiteral): a SyntaxError if the string holds an unpaired surrogate.
  on([ts.SyntaxKind.StringLiteral], (ctx, node) => {
    const { parent } = node;
    if (!ts.isStringLiteral(node) || !hasLoneSurrogate(node.text)) return;
    if (ts.isExportSpecifier(parent) || ts.isImportSpecifier(parent) || ts.isNamespaceExport(parent))
      ctx.addError(node, "A module export name may not hold an unpaired surrogate");
  });
}
