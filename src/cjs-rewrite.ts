// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// CommonJS `require()` → ESM import rewrite (#1279).
//
// Phase 1: detect static top-level `X = require('Y')` declarations — including
// grouped `const a = require("a"),
// b = require("b")` declarations — and rewrite them to ESM `import`
// declarations. After rewrite, the existing import resolver
// (`resolveAllImports`), preprocessor (`preprocessImports`) and TypeScript-based
// multi-source analyzer all see them as regular ESM imports and link them
// correctly.
//
// We deliberately keep this conservative — only top-level declarations whose
// initializer is a direct call to `require` with a single string-literal argument.
// A `var`/`let` binding is rewritten only when a source-wide conservative scan
// proves it is never reassigned; otherwise it remains CommonJS so an immutable
// ESM binding cannot change its semantics. A CommonJS entry can leave a
// property read for the loader graph. Its required value may have properties
// that the ES module facade does not expose.

import { isWrapperName, wrapperNames } from "./cjs-wrapper-names.js";
import { isNonReferenceName, isTypePosition, outermostParenthesized } from "./shared/binding-writes.js";
import { constantStringValue } from "./shared/literal-string-value.js";
import { nodesOf } from "./shared/syntax-nodes.js";
import { ts } from "./ts-api.js";
import { PositionMap } from "./position-map.js";
import { isNodeBuiltin, normalizeNodeBuiltin } from "./import-resolver.js";

/** The variable that holds `module.exports` of a CommonJS module that became an ES module. */
export const DEFAULT_EXPORT = "__cjs_default_export";

/** A single require() call rewrite plan. */
interface RequireRewrite {
  /** Position in the original source where the variable statement starts. */
  start: number;
  /** Position in the original source where the variable statement ends. */
  end: number;
  /** The replacement text (an ESM import declaration). */
  text: string;
}

/**
 * Rewrite top-level `const X = require('Y')` and `const { ... } = require('Y')` patterns
 * to ESM `import` declarations.
 *
 * Returns the original source unchanged if no top-level require() calls are present.
 */
export function rewriteCjsRequire(source: string, opts?: CjsRewriteOptions): string {
  return rewriteCjsRequireWithMap(source, opts).source;
}

/** #6479 — options for the textual pre-filter (tests disable it to compare outputs). */
export interface CjsRewriteOptions {
  /** Set `false` to force the AST pass even when the source has no CJS token. */
  prefilter?: boolean;
  /** Link requires at their use sites when a CommonJS entry reads properties of the required value. */
  linkMembers?: boolean;
  /** The specifier to import from: members by their names, or as the default the whole that `require` gives. */
  specifierOf?: (specifier: string, part: keyof RequiredFrom) => string;
}

/** The specifiers to import what `require` loads from: its members, and the whole. */
interface RequiredFrom {
  readonly members: string;
  readonly whole: string;
}

type RequireImport = (expression: ts.Expression) => RequiredFrom | null;

/**
 * An imported module runs before the entry body. Once a call needs the
 * CommonJS loader, leave the entry's other dependencies to that loader too.
 * Source positions cannot prove order when a function declared later runs first.
 */
function requireImports(sf: ts.SourceFile, from: RequiredFromSpecifier, linkMembers = false): RequireImport {
  const useLoader =
    linkMembers &&
    wrapperNames(sf).requires.some(({ call, specifier }) => {
      if (isNodeBuiltin(specifier)) return false;
      const parent = outermostParenthesized(call).parent;
      return (
        ts.isPropertyAccessExpression(parent) ||
        ts.isElementAccessExpression(parent) ||
        !ts.isIdentifier(call.expression) ||
        call.arguments.length !== 1 ||
        !!ts.findAncestor(call, ts.isFunctionLike)
      );
    });
  return (expression) => {
    const raw = extractRequireSpecifier(expression);
    if (raw === null) return null;
    return useLoader && !isNodeBuiltin(raw) ? null : from(raw);
  };
}

type RequiredFromSpecifier = (specifier: string) => RequiredFrom;

const requiredFrom =
  (specifierOf: CjsRewriteOptions["specifierOf"] = (specifier) => specifier): RequiredFromSpecifier =>
  (raw) => {
    if (!isNodeBuiltin(raw)) return { members: specifierOf(raw, "members"), whole: specifierOf(raw, "whole") };
    // Keep typed builtin exports (e.g. events.EventEmitter) on the shared node: surface.
    const builtin = `node:${normalizeNodeBuiltin(raw)}`;
    return { members: builtin, whole: builtin };
  };

/**
 * #6479 — cheap textual gate in front of the `ts.createSourceFile` parse.
 *
 * On a multi-file graph this pass parsed every source, and on the self-compile
 * graph (1,381 files / 34 MB) that cost 2.5 s while only ~8 % of files carry
 * any CommonJS surface at all. A false positive costs one wasted parse whose
 * output is identical; a false negative silently drops a rewrite, so the
 * pattern is a deliberate superset of every shape the AST visitor below can
 * act on:
 *
 * | rewrite shape                                  | produced by                               | matched by       |
 * | ---------------------------------------------- | ----------------------------------------- | ---------------- |
 * | `const X = require("Y")`                       | `tryRenderRequireImport` (default import) | `require\s*\(`   |
 * | `const { a, b: c } = require("Y")`             | `tryRenderRequireImport` (named import)   | `require\s*\(`   |
 * | `const X = require("Y").member`                | `tryRenderRequireImport` (member import)  | `require\s*\(`   |
 * | `const X = require("Y")(args)`                 | `tryRenderRequireImport` (factory call)   | `require\s*\(`   |
 * | `var`/`let` forms of all of the above          | `tryRewriteStatement` (not `const`)       | `require\s*\(`   |
 * | `module.exports = <expr>` (single assignment)  | `tryRewriteSingleModuleExportsAssignment` | `module\s*\.\s*exports` |
 * | `module.exports = require("Y")`                | same, re-exported default                 | `require\s*\(`   |
 * | `import X = require("Y")`                      | `tryRewriteImportEquals`                  | `require\s*\(`   |
 * | `export = <expr>`                              | `tryRewriteSingleModuleExportsAssignment` | `export\s*=`     |
 * | `module.exports` / `exports.foo` wrapping      | `shouldWrapModuleExports` + its visitor   | `module\s*\.\s*exports`, `exports\s*\.` |
 *
 * Every one of those requires the literal token `require`, `module.exports` or
 * `exports.` in the source, because the AST guards compare identifier text
 * against those exact names. This is strictly wider than the `includes("require(")`
 * check it replaces (whitespace before `(` is now allowed) on the require side.
 */
const CJS_SURFACE_RE = /\brequire\s*\(|\bmodule\s*\.\s*exports\b|\bexports\s*\.|\bexport\s*=/;

/**
 * #1928 — like {@link rewriteCjsRequire} but also returns a `PositionMap` from
 * the rewritten output back to the input, so diagnostics computed against the
 * rewritten source can report the user's original line numbers. `import`
 * declarations can be longer (and multi-line) than the `const … = require(…)`
 * they replace, shifting everything below.
 */
export function rewriteCjsRequireWithMap(
  source: string,
  opts?: CjsRewriteOptions,
): { source: string; positionMap: PositionMap } {
  // Cheap pre-check (#6479): dependency leaves may have no `require()` calls but
  // still need their `module.exports` value surfaced for a rewritten importer,
  // so the gate covers the export surface too. See `CJS_SURFACE_RE`.
  if (opts?.prefilter !== false && !CJS_SURFACE_RE.test(source)) {
    return { source, positionMap: PositionMap.identity() };
  }

  const sf = ts.createSourceFile("__cjs_rewrite__.ts", source, ts.ScriptTarget.Latest, true);
  const rewrites: RequireRewrite[] = [];
  const from = requiredFrom(opts?.specifierOf);
  const importOf = requireImports(sf, from, opts?.linkMembers);

  for (const stmt of sf.statements) {
    const rewrite = tryRewriteStatement(stmt, sf, importOf, from);
    if (rewrite) rewrites.push(rewrite);
  }

  // A single top-level `module.exports = value` is already a complete default
  // export. Rewrite the whole assignment in place instead of routing it through
  // the mutable compatibility object below. Besides being closer to the source,
  // this preserves callable identity for the ubiquitous
  // `module.exports = function factory() {}` package leaf.
  const directDefaultExport = tryRewriteSingleModuleExportsAssignment(sf, importOf);
  if (directDefaultExport) rewrites.push(directDefaultExport);

  // (#6876) `require('<literal>')` inside module-scope control flow — the
  // `process.env.NODE_ENV` idiom (`if (…) { module.exports = require('./a') }
  // else { … require('./b') }`) every React-family package uses. Hoist each
  // distinct specifier to one module-scope default import (the same binding
  // the top-level `const x = require('…')` rewrite produces) and replace the
  // call with it. Evaluation becomes eager at module init, as under a bundler.
  const hoistedImports = collectInBranchRequireHoists(sf, rewrites, importOf);

  // A static require rewrite turns a CommonJS file into an ESM file. Surface
  // its `module.exports` value explicitly before that happens, including
  // assignment expressions nested in a UMD wrapper. Otherwise TypeScript no
  // longer exposes a default-export symbol for the rewritten dependency and
  // importers silently receive null.
  const wrapModuleExports = directDefaultExport === null && shouldWrapModuleExports(sf);
  if (wrapModuleExports) {
    const visit = (node: ts.Node): void => {
      if (isModuleExports(node, sf)) {
        rewrites.push({
          start: node.getStart(sf),
          end: node.end,
          text: DEFAULT_EXPORT,
        });
        return;
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  }

  if (rewrites.length === 0 && !wrapModuleExports) {
    return { source, positionMap: PositionMap.identity() };
  }

  // #6751 — only the literal `module.exports` spelling is rewritten to the
  // export cell above. A write through an alias of `module` (lodash's
  // `freeModule = … && module; freeModule.exports = _`) lands on the `module`
  // object instead, so seed its `exports` slot and adopt the slot when the body
  // replaced it.
  const observeAlias = wrapModuleExports && moduleIsAliased(sf);
  const modulePrelude =
    hoistedImports +
    (wrapModuleExports
      ? "/** @type {any} */ let __cjs_default_export = Object.create(Object.prototype);\n" +
        "/** @type {any} */ const exports = __cjs_default_export;\n" +
        (observeAlias
          ? "/** @type {any} */ const module = { exports: __cjs_default_export };\n"
          : "/** @type {any} */ const module = {};\n")
      : "");
  // Export the binding, not an `export default <expression>` snapshot. CommonJS
  // is allowed to replace `module.exports` while the module executes; importers
  // must observe that final/live cell rather than the empty object seeded by the
  // prelude before the assignment runs.
  const moduleFooter = wrapModuleExports
    ? (observeAlias ? "\nif (module.exports !== exports) __cjs_default_export = module.exports;" : "") +
      "\nexport { __cjs_default_export as default };\n"
    : "";

  const positionMap = new PositionMap([
    ...(modulePrelude ? [{ origStart: 0, origEnd: 0, newLength: modulePrelude.length }] : []),
    ...rewrites.map((r) => ({ origStart: r.start, origEnd: r.end, newLength: r.text.length })),
    ...(moduleFooter ? [{ origStart: source.length, origEnd: source.length, newLength: moduleFooter.length }] : []),
  ]);

  // Apply rewrites in reverse order so positions stay valid.
  rewrites.sort((a, b) => b.start - a.start);
  let result = source;
  for (const r of rewrites) {
    result = result.substring(0, r.start) + r.text + result.substring(r.end);
  }
  result = modulePrelude + result + moduleFooter;
  return { source: result, positionMap };
}

/**
 * `module.exports` of the file itself. (#10226) A bundle hands each CommonJS module in it a `module` and `exports` of
 * its own, such as parameters of a function: these are names like any other.
 */
const isModuleExports = (node: ts.Node, sf: ts.SourceFile): boolean =>
  ts.isPropertyAccessExpression(node) && node.name.text === "exports" && isWrapperName(node.expression, "module", sf);

/** The file's `module` or `exports`. A UMD library may only ask whether they are there and hand them on. */
const isExportReference = (node: ts.Node, sf: ts.SourceFile): boolean =>
  isWrapperName(node, "module", sf) || isWrapperName(node, "exports", sf);

/**
 * The value of `module.exports = value`, or (#11062) of `export = value`, which TypeScript compiles to it and
 * allows beside no other export. A file with the former has no other use of `module` or `exports`.
 */
function onlyExportedValue(sf: ts.SourceFile): { statement: ts.Statement; value: ts.Expression } | undefined {
  for (const statement of sf.statements) {
    if (ts.isExportAssignment(statement) && statement.isExportEquals) return { statement, value: statement.expression };
  }
  if (nodesOf(sf, (node): node is ts.Identifier => isExportReference(node, sf)).length !== 1) return undefined;
  for (const statement of sf.statements) {
    if (!ts.isExpressionStatement(statement) || !ts.isBinaryExpression(statement.expression)) continue;
    const { left, operatorToken, right } = statement.expression;
    if (operatorToken.kind === ts.SyntaxKind.EqualsToken && isModuleExports(left, sf))
      return { statement, value: right };
  }
  return undefined;
}

/** Rewrite the assignment of {@link onlyExportedValue} to an ESM default export. */
function tryRewriteSingleModuleExportsAssignment(sf: ts.SourceFile, importOf: RequireImport): RequireRewrite | null {
  const exported = onlyExportedValue(sf);
  if (!exported) return null;
  const { statement, value } = exported;
  const start = statement.getStart(sf);
  const required = importOf(value);
  if (required === null) {
    return { start, end: statement.end, text: `export default ${value.getText(sf)};${namedExportsOf(sf, value)}` };
  }
  const importName = `__cjs_default_export_value_${value.parent.pos}`;
  return {
    start,
    end: statement.end,
    text: `${defaultImport(importName, required.whole)}\nexport default ${importName};`,
  };
}

/**
 * (#1277) `module.exports = { inc, times2: _double }` names its exports. The
 * CJS export walker in `declarations.ts` (pattern 1c) surfaced each
 * function-valued property as its own Wasm export, but since the single-
 * assignment rewrite above (ad543a660e) the walker only ever sees
 * `export default { … }`, so `inc` / `times2` silently stopped being exported.
 * Importers lost the names too: a multi-file `const { Config } =
 * require("./config.js")` (rewritten to a named import) failed type-checking
 * with TS2614 against a default-only module (eslint `lib/config/config.js`,
 * `lib/shared/deep-merge-arrays.js`). Re-state the names as an ESM named-export
 * clause — the names Node's CommonJS named-export detection gives importers —
 * for every shorthand / `key: identifier` property whose identifier is a
 * TOP-LEVEL declaration of this file (function, class or variable, including
 * a destructured `const { Linter } = require(…)` — eslint's `lib/api.js`).
 * The Wasm export walker still surfaces only the function-valued ones, as
 * pattern 1c did. Anything else (computed keys, methods, other values,
 * `default`) keeps the default-export-only rewrite.
 */
/** Every name a (possibly destructuring) binding introduces. */
function addBindingNames(name: ts.BindingName, into: Set<string>): void {
  if (ts.isIdentifier(name)) {
    into.add(name.text);
    return;
  }
  for (const element of name.elements) {
    if (ts.isBindingElement(element)) addBindingNames(element.name, into);
  }
}

function namedExportsOf(sf: ts.SourceFile, value: ts.Expression): string {
  if (!ts.isObjectLiteralExpression(value)) return "";
  const declared = new Set<string>();
  for (const statement of sf.statements) {
    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name) {
      declared.add(statement.name.text);
    } else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        addBindingNames(declaration.name, declared);
      }
    }
  }
  const specifiers: string[] = [];
  const seen = new Set<string>();
  for (const property of value.properties) {
    let key: string | undefined;
    let local: string | undefined;
    if (ts.isShorthandPropertyAssignment(property) && property.objectAssignmentInitializer === undefined) {
      key = local = property.name.text;
    } else if (
      ts.isPropertyAssignment(property) &&
      ts.isIdentifier(property.name) &&
      ts.isIdentifier(property.initializer)
    ) {
      key = property.name.text;
      local = property.initializer.text;
    }
    if (!key || !local || key === "default" || seen.has(key) || !declared.has(local)) continue;
    seen.add(key);
    specifiers.push(key === local ? key : `${local} as ${key}`);
  }
  return specifiers.length === 0 ? "" : `\nexport { ${specifiers.join(", ")} };`;
}

/** True for a script that uses the ambient CommonJS `module` or `exports`. */
function shouldWrapModuleExports(sf: ts.SourceFile): boolean {
  // A genuine ESM source owns its module surface already. Rewriting an
  // incidental `module.exports` reference there would invent a second default
  // export and can change user-defined `module` semantics.
  if (
    sf.statements.some(
      (stmt) =>
        ts.isImportDeclaration(stmt) ||
        ts.isImportEqualsDeclaration(stmt) ||
        ts.isExportAssignment(stmt) ||
        ts.isExportDeclaration(stmt) ||
        (ts.canHaveModifiers(stmt) &&
          (ts.getModifiers(stmt)?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) ?? false)),
    )
  ) {
    return false;
  }

  // Do not shadow a real top-level binding named `module` or `exports`.
  for (const stmt of sf.statements) {
    if (
      ((ts.isFunctionDeclaration(stmt) || ts.isClassDeclaration(stmt)) &&
        (stmt.name?.text === "module" || stmt.name?.text === "exports")) ||
      (ts.isVariableStatement(stmt) &&
        stmt.declarationList.declarations.some(
          (declaration) =>
            ts.isIdentifier(declaration.name) &&
            (declaration.name.text === "module" || declaration.name.text === "exports"),
        ))
    ) {
      return false;
    }
  }

  const refersToExports = (node: ts.Node): boolean =>
    isExportReference(node, sf) || ts.forEachChild(node, refersToExports) === true;
  return refersToExports(sf);
}

/**
 * #6751 — true when `module` is read as a value anywhere other than the
 * literal `module.exports` spelling (e.g. `var freeModule = … && module`), so a
 * `module.exports` write can reach the module object through an alias.
 */
function moduleIsAliased(sf: ts.SourceFile): boolean {
  const isAlias = (node: ts.Node): boolean =>
    (isWrapperName(node, "module", sf) && !isModuleExports(node.parent, sf)) || ts.forEachChild(node, isAlias) === true;
  return isAlias(sf);
}

/**
 * Inspect a top-level statement and, if it is a recognized CJS require() pattern,
 * return a rewrite plan that replaces it with an ESM import declaration.
 */
function tryRewriteStatement(
  stmt: ts.Statement,
  sf: ts.SourceFile,
  importOf: RequireImport,
  from: RequiredFromSpecifier,
): RequireRewrite | null {
  if (ts.isImportEqualsDeclaration(stmt)) return tryRewriteImportEquals(stmt, sf, from);
  if (!ts.isVariableStatement(stmt)) return null;
  const isConst = (stmt.declarationList.flags & ts.NodeFlags.Const) !== 0;

  const imports: string[] = [];
  for (const decl of stmt.declarationList.declarations) {
    const importText = tryRenderRequireImport(decl, importOf);
    // Keep the rewrite atomic. Mixing a rewritten import with a residual
    // declarator would change declaration order and binding semantics.
    if (importText === null) return null;
    // Asked last: it walks over the whole file (#9942).
    if (!isConst && bindingIsReassigned(sf, decl)) return null;
    imports.push(importText);
  }
  if (imports.length === 0) return null;
  return { start: stmt.getStart(sf), end: stmt.end, text: imports.join("\n") };
}

/**
 * (#11062) `import X = require("Y")`, which TypeScript compiles to `const X = require("Y")`, or to nothing where the
 * name only stands in types.
 */
function tryRewriteImportEquals(
  stmt: ts.ImportEqualsDeclaration,
  sf: ts.SourceFile,
  from: RequiredFromSpecifier,
): RequireRewrite | null {
  const { moduleReference, isTypeOnly, name, modifiers } = stmt;
  if (isTypeOnly || !ts.isExternalModuleReference(moduleReference)) return null;
  const { expression } = moduleReference;
  if (!ts.isStringLiteral(expression)) return null;
  const isExported = modifiers?.some(({ kind }) => kind === ts.SyntaxKind.ExportKeyword) === true;
  const isValue = (node: ts.Node): node is ts.Identifier =>
    ts.isIdentifier(node) &&
    node !== name &&
    node.text === name.text &&
    !isNonReferenceName(node) &&
    !isTypePosition(node);
  if (!isExported && nodesOf(sf, isValue).length === 0) return null;
  const text = defaultImport(name.text, from(expression.text).whole);
  return { start: stmt.getStart(sf), end: stmt.end, text: isExported ? `${text}\nexport { ${name.text} };` : text };
}

/**
 * Prove that changing a mutable CommonJS require binding into an ESM import is
 * representation-safe. The scan deliberately over-approximates writes: a
 * same-named shadowed local may make us decline a valid rewrite, but can never
 * make us freeze a genuinely reassigned binding.
 */
function bindingIsReassigned(sf: ts.SourceFile, declaration: ts.VariableDeclaration): boolean {
  if (!ts.isIdentifier(declaration.name)) return true;
  const name = declaration.name.text;
  let reassigned = false;
  const contains = (root: ts.Node, candidate: ts.Node): boolean =>
    candidate.pos >= root.pos && candidate.end <= root.end;
  const visit = (node: ts.Node): void => {
    if (reassigned) return;
    if (ts.isIdentifier(node) && node !== declaration.name && node.text === name) {
      for (let parent: ts.Node | undefined = node.parent; parent; parent = parent.parent) {
        if (
          ts.isBinaryExpression(parent) &&
          contains(parent.left, node) &&
          parent.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
          parent.operatorToken.kind <= ts.SyntaxKind.LastAssignment
        ) {
          reassigned = true;
          return;
        }
        if (
          (ts.isPrefixUnaryExpression(parent) || ts.isPostfixUnaryExpression(parent)) &&
          contains(parent.operand, node) &&
          (parent.operator === ts.SyntaxKind.PlusPlusToken || parent.operator === ts.SyntaxKind.MinusMinusToken)
        ) {
          reassigned = true;
          return;
        }
        if ((ts.isForInStatement(parent) || ts.isForOfStatement(parent)) && contains(parent.initializer, node)) {
          reassigned = true;
          return;
        }
        if (ts.isStatement(parent) || ts.isSourceFile(parent)) break;
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return reassigned;
}

/** const X = require('Y') → import X from 'Y' */
const defaultImport = (name: string, specifier: string): string => `import ${name} from ${JSON.stringify(specifier)};`;

/** Render one static require declarator as an ESM import, or reject it. */
function tryRenderRequireImport(decl: ts.VariableDeclaration, importOf: RequireImport): string | null {
  const init = decl.initializer;
  if (!init) return null;
  const member = ts.isPropertyAccessExpression(init) ? init : undefined;
  const factory = ts.isCallExpression(init) && ts.isCallExpression(init.expression) ? init : undefined;
  const required = importOf(member?.expression ?? factory?.expression ?? init);
  if (required === null) return null;
  const members = JSON.stringify(required.members);

  // Now look at the binding pattern to decide between default-import and named-import.
  if (ts.isIdentifier(decl.name)) {
    // const result = require('factory')(args) → import factory; const result = factory(args)
    //
    // The factory call remains ordinary source so its result keeps the original
    // binding semantics; only the static require edge is converted to the ESM
    // graph. Include the declaration position in the synthetic binding to avoid
    // collisions when one statement invokes the same package more than once.
    if (factory) {
      const importName = `__cjs_require_${decl.name.text}_${decl.pos}`.replace(/[^A-Za-z0-9_$]/g, "_");
      const declarationKind =
        decl.parent.flags & ts.NodeFlags.Const ? "const" : decl.parent.flags & ts.NodeFlags.Let ? "let" : "var";
      const args = factory.arguments.map((arg) => arg.getText(decl.getSourceFile())).join(", ");
      return (
        `${defaultImport(importName, required.whole)}\n` +
        `${declarationKind} ${decl.name.text} = ${importName}(${args});`
      );
    }
    if (member) return `import { ${member.name.text} as ${decl.name.text} } from ${members};`;
    return defaultImport(decl.name.text, required.whole);
  }

  if (member || factory) return null;

  if (ts.isObjectBindingPattern(decl.name)) {
    // const { a, b: c } = require('Y') → import { a, b as c } from 'Y'
    // We only support the simple cases — no default values, no rest patterns,
    // no nested destructuring. Anything more complex bails out and the original
    // statement is preserved.
    const named: string[] = [];
    for (const el of decl.name.elements) {
      // Rest element: `const { ...rest } = require(...)` — not expressible in ESM.
      if (el.dotDotDotToken) return null;
      // Default initializer: `const { a = 1 } = require(...)` — not expressible.
      if (el.initializer) return null;
      // The binding target must be a plain identifier.
      if (!ts.isIdentifier(el.name)) return null;
      const localName = el.name.text;
      // `propertyName` is set when the source uses `b: c` aliasing.
      if (el.propertyName) {
        if (!ts.isIdentifier(el.propertyName)) return null;
        // ESM import binding names must be valid JS identifiers; computed keys would
        // not parse anyway because we already require an identifier propertyName.
        named.push(`${el.propertyName.text} as ${localName}`);
      } else {
        named.push(localName);
      }
    }
    if (named.length === 0) {
      // Empty destructuring is legal but pointless; treat as a side-effect import.
      return `import ${members};`;
    }
    return `import { ${named.join(", ")} } from ${members};`;
  }

  // Array destructuring or other patterns — leave alone.
  return null;
}

/**
 * (#6876) Find `require('<literal>')` calls nested in module-scope control
 * flow (not inside functions or classes, and not inside a statement another
 * rewrite already replaces), register a call-site rewrite to a hoisted
 * binding for each, and return the import lines to prepend. One import per
 * distinct specifier.
 */
function collectInBranchRequireHoists(sf: ts.SourceFile, rewrites: RequireRewrite[], importOf: RequireImport): string {
  const taken = rewrites.map((r) => ({ start: r.start, end: r.end }));
  const covered = (start: number, end: number): boolean => taken.some((t) => start >= t.start && end <= t.end);
  const bindingBySpec = new Map<string, string>();
  const lines: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isFunctionLike(node) || ts.isClassLike(node)) return;
    if (ts.isCallExpression(node)) {
      const moduleSpec = importOf(node)?.whole;
      if (moduleSpec !== undefined) {
        const start = node.getStart(sf);
        if (covered(start, node.end)) return;
        let name = bindingBySpec.get(moduleSpec);
        if (name === undefined) {
          name = `__cjs_hoisted_require_${bindingBySpec.size}`;
          bindingBySpec.set(moduleSpec, name);
          lines.push(defaultImport(name, moduleSpec));
        }
        rewrites.push({ start, end: node.end, text: name });
        return;
      }
    }
    ts.forEachChild(node, visit);
  };
  for (const stmt of sf.statements) {
    // Top-level variable statements are the existing rewrite's domain: the
    // ones it declines (reassigned bindings, rest patterns, default
    // initializers) stay as written, by design (#1279).
    if (ts.isVariableStatement(stmt) || covered(stmt.getStart(sf), stmt.end)) continue;
    visit(stmt);
  }
  return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
}

/**
 * The name in `require("name")`, where the text spells it, or null.
 */
export function extractRequireSpecifier(expr: ts.Node): string | null {
  if (!ts.isCallExpression(expr)) return null;
  if (!ts.isIdentifier(expr.expression) || expr.expression.text !== "require") return null;
  if (expr.arguments.length !== 1) return null;
  return constantStringValue(expr.arguments[0]!) ?? null;
}
