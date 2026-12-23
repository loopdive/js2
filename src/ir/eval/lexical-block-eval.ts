// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ParsedEvalScript } from "../../frontend/eval/script.js";
import { evalBodyHasUseStrictDirective } from "../../shared/use-strict-directive.js";
import { annexBBlockFunctions } from "../../shared/annexb-block-functions.js";
import { identifierWritesOf, isNonReferenceName } from "../../shared/binding-writes.js";
import { isReceiverBindingFunction } from "../../shared/body-references-own-this.js";
import { GLOBAL_ALIASES } from "../realm/builtin-global-binding.js";
import { ts } from "../../ts-api.js";

/** Region where a read after the declaration is dominated by its initialization.
 * A for-in/of right-hand side runs before the first binding exists. A switch
 * can start in any clause and skip a declaration in an earlier clause. */
function initializedRegion(list: ts.VariableDeclarationList): ts.Node | undefined {
  const parent = list.parent;
  if (ts.isForInStatement(parent) || ts.isForOfStatement(parent)) return parent.statement;
  if (ts.isForStatement(parent)) return parent;
  if (!ts.isVariableStatement(parent)) return;
  const scope = parent.parent;
  if (ts.isSourceFile(scope) || ts.isBlock(scope) || ts.isCaseOrDefaultClause(scope)) return scope;
}

/** B.3.2.3. The called Script may use ordinary block lowering only if eval creates no
 * var binding in its caller and every lexical name is read after its declaration. */
export function hasOnlyLexicalEvalBindings(script: ParsedEvalScript): boolean {
  return validBlockBindings(script.sourceFile, script.evalIsStrict, false);
}

/** A mixed eval has the same initialization and capture constraints as a lexical
 * eval. Its eligible block functions also need the global publication proof. */
export function validBlockBindings(source: ts.SourceFile, strict: boolean, allowVarCopies: boolean): boolean {
  const blocks = annexBBlockFunctions(source);
  if (
    !blocks.length ||
    blocks.some(
      ({ declaration, writesVar }) =>
        (writesVar && !allowVarCopies) ||
        declaration.asteriskToken ||
        ts.getCombinedModifierFlags(declaration) & ts.ModifierFlags.Async ||
        (!strict && evalBodyHasUseStrictDirective(declaration.body!.statements)),
    )
  )
    return false;
  const functions = new Set<ts.FunctionDeclaration>(blocks.map(({ declaration }) => declaration));
  const lexicals = new Map<string, { declaration: ts.VariableDeclaration; region: ts.Node }>();
  const references = new Map<string, ts.Identifier[]>();
  const unsupported = (node: ts.Node): true | undefined => {
    const iterationDeclaration =
      (ts.isForInStatement(node) || ts.isForOfStatement(node)) && ts.isVariableDeclarationList(node.initializer);
    if (
      (ts.isFunctionDeclaration(node) && !functions.has(node)) ||
      ts.isClassLike(node) ||
      ts.isWithStatement(node) ||
      (ts.isIdentifier(node) && node.text === "eval") ||
      (!iterationDeclaration && identifierWritesOf(node).length)
    )
      return true;
    if (ts.isVariableDeclarationList(node)) {
      const region = initializedRegion(node);
      if (!(node.flags & ts.NodeFlags.BlockScoped) || !region) return true;
      for (const declaration of node.declarations) {
        if (!ts.isIdentifier(declaration.name) || lexicals.has(declaration.name.text)) return true;
        lexicals.set(declaration.name.text, { declaration, region });
      }
    }
    if (ts.isIdentifier(node) && !isNonReferenceName(node)) {
      const bucket = references.get(node.text);
      if (bucket) bucket.push(node);
      else references.set(node.text, [node]);
    }
    return ts.forEachChild(node, unsupported);
  };
  if (unsupported(source)) return false;
  // This lowering binds a lexical at its declaration. A closure may execute before then
  // or retain a different block entry. Defer those cases until the IR models its TDZ.
  for (const [name, { declaration, region }] of lexicals)
    if (
      references
        .get(name)
        ?.some(
          (id) =>
            id !== declaration.name &&
            (id.pos < declaration.end ||
              id.pos < region.pos ||
              id.end > region.end ||
              ts.findAncestor(id, ts.isFunctionLike) !== undefined),
        )
    )
      return false;
  return true;
}

/** The standalone global object models the property cells of observed Script vars. An
 * eval that introduces only lexical bindings must not expose a fabricated realm property. */
export function mayObserveUnmodelledEvalRealm(
  sources: readonly ts.SourceFile[],
  evalSources: ReadonlySet<ts.SourceFile>,
  scriptVars: ReadonlySet<string> | undefined,
  permitsDescriptorRead?: (call: ts.CallExpression) => boolean,
  privateLiterals?: ReadonlySet<ts.Node>,
): boolean {
  const blockNames = new Set(
    [...evalSources].flatMap((file) => annexBBlockFunctions(file).map(({ declaration }) => declaration.name.text)),
  );
  const visit = (node: ts.Node): true | undefined => {
    if (privateLiterals?.has(node)) return;
    const receiver = node.kind === ts.SyntaxKind.ThisKeyword;
    if (receiver || (ts.isIdentifier(node) && GLOBAL_ALIASES.has(node.text) && !isNonReferenceName(node))) {
      const use = node.parent;
      if (ts.isCallExpression(use) && use.arguments[0] === node && permitsDescriptorRead?.(use)) return;
      const key = ts.isPropertyAccessExpression(use) && use.expression === node ? use.name.text : undefined;
      const localReceiver =
        receiver &&
        ts.findAncestor(node, (ancestor) => isReceiverBindingFunction(ancestor) || ts.isClassLike(ancestor));
      if (!localReceiver || (key !== undefined && blockNames.has(key))) {
        if (key === undefined || !scriptVars?.has(key)) return true;
      }
    }
    return ts.forEachChild(node, visit);
  };
  return sources.some((file) => visit(file));
}
