// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { applyEdits, freshName, ownThisEdits, replacement } from "../node/commonjs/cjs-module-loader.js";
import { wrapperNames, memberName, requireCall } from "../node/commonjs/cjs-wrapper-names.js";
import { resolvesToSourceBinding } from "../ir/analysis/ast-scope.js";
import { namesVariable } from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";

/** A self-contained script with no way to read the wrapper or global object
 * can keep the ordinary entry. Be conservative about computed names,
 * escaped identifiers, indirect evaluation and loading other code. */
export function needsEvalBindings(source: ts.SourceFile) {
  function reads(node: ts.Node): boolean {
    if (
      node.kind === ts.SyntaxKind.ThisKeyword ||
      node.kind === ts.SyntaxKind.ImportKeyword ||
      ts.isElementAccessExpression(node)
    )
      return true;
    if (
      ts.isIdentifier(node) &&
      /^(?:globalThis|global|module|exports|require|__dirname|__filename|arguments|process|eval|Function|constructor)$/.test(
        node.text,
      )
    )
      return true;
    return ts.forEachChild(node, (child) => reads(child) || undefined) === true;
  }
  return reads(source);
}

/** A Node -e script runs in the global context. Its lexical declarations can
 * shadow the CommonJS names that the file loader supplies as parameters. */
export function evalScriptText(source: ts.SourceFile, requests: Set<string>) {
  const receiver = freshName(source, "__eval_global");
  const edits = ownThisEdits(source, receiver);
  const receivers = new Set(edits.map((edit) => edit.start));
  const prefix = edits.length ? `const ${receiver}=globalThis;\n` : "";
  // Script code can use await as an identifier. The generated module cannot.
  if (/await|require|\\u/.test(source.text)) {
    const local = freshName(source, "__eval_await");
    function visit(node: ts.Node): void {
      // Keep calls through a mutable global property intact. Register only
      // the possible target of the original require function.
      if (
        (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) &&
        memberName(node) === "require"
      ) {
        const owner = node.expression;
        if (
          (ts.isIdentifier(owner) && owner.text === "globalThis" && !resolvesToSourceBinding(owner)) ||
          (owner.kind === ts.SyntaxKind.ThisKeyword && receivers.has(owner.getStart()))
        ) {
          const request = requireCall(node);
          if (request) requests.add(request.specifier);
        }
      }
      if (ts.isIdentifier(node) && node.text === "await" && namesVariable(node) && resolvesToSourceBinding(node)) {
        const parent = node.parent;
        if (ts.isBindingElement(parent) && parent.propertyName === node) return;
        const shorthand =
          ts.isShorthandPropertyAssignment(parent) ||
          (ts.isBindingElement(parent) &&
            !parent.propertyName &&
            !parent.dotDotDotToken &&
            ts.isObjectBindingPattern(parent.parent));
        edits.push(replacement(node, shorthand ? "await: " + local : local));
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
  const body = edits.length ? applyEdits(source.text, edits) : source.text;
  if (!prefix && !wrapperNames(source).declared.size) return body;
  return prefix + "{\n" + body.replace(/^#!/, "//") + "\n}";
}
