// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { scriptGlobalDeclarations } from "../../shared/eval-declaration-names.js";
import { excludedGlobalKey } from "../realm/script-var-properties.js";
import { GLOBAL_CONSTANTS } from "../../shared/ambient-intrinsics.js";
import { isPrimitiveLiteral, keyedDescriptorDefinition } from "../objects/descriptor-literal.js";
import { inertSetup } from "../analysis/first-evaluation.js";
import type { LiteralDynamicCodeSites } from "./literal-dynamic-code.js";

function constant(node: ts.Expression): boolean {
  return isPrimitiveLiteral(node) || node.kind === ts.SyntaxKind.NullKeyword;
}

// The declaration text cannot run user code before a block function is copied.
function declarationsOnly(node: ts.Node): boolean {
  if (ts.isFunctionDeclaration(node) || ts.isEmptyStatement(node)) return true;
  if (ts.isBlock(node) || ts.isSourceFile(node)) return node.statements.every(declarationsOnly);
  if (ts.isIfStatement(node))
    return (
      constant(node.expression) &&
      declarationsOnly(node.thenStatement) &&
      (!node.elseStatement || declarationsOnly(node.elseStatement))
    );
  return (
    ts.isSwitchStatement(node) &&
    constant(node.expression) &&
    node.caseBlock.clauses.every(
      (c) => (!ts.isCaseClause(c) || constant(c.expression)) && c.statements.every(declarationsOnly),
    )
  );
}

function writableData(key: ts.Expression, descriptor: ts.Expression): boolean {
  const definition = keyedDescriptorDefinition(key, descriptor);
  if (!definition || definition.throws) return false;
  const fields = definition.definitions[0]!.fields;
  return (
    fields.some((f) => f.name === "writable" && f.initializer.kind === ts.SyntaxKind.TrueKeyword) &&
    fields.every(
      ({ initializer }) =>
        constant(initializer) || ts.isFunctionExpression(initializer) || ts.isArrowFunction(initializer),
    )
  );
}

export interface BlockPublication {
  readonly site: ts.CallExpression;
  readonly body: ts.SourceFile;
  readonly definition: ts.CallExpression;
  readonly privateLiterals: ReadonlySet<ts.Node>;
}

/** Do not let the global object escape through the alias or its reader. */
function confined(
  script: ts.SourceFile,
  body: ts.SourceFile,
  allowed: readonly ts.Identifier[],
  skip?: ts.Node,
): boolean {
  const visit = (n: ts.Node): true | undefined => {
    if (n === skip) return;
    if (ts.isIdentifier(n) && allowed.some((id) => id.text === n.text) && !allowed.includes(n)) return true;
    return ts.forEachChild(n, visit);
  };
  return !visit(script) && !visit(body);
}

function readsAlias(script: ts.SourceFile, body: ts.SourceFile, target: ts.Expression, alias: ts.Identifier): boolean {
  if (!ts.isCallExpression(target) || target.arguments.length || !ts.isIdentifier(target.expression)) return false;
  const name = target.expression.text;
  const getters = script.statements.filter(ts.isFunctionDeclaration).filter((f) => f.name?.text === name);
  const getter = getters[0];
  if (
    !getter ||
    getters.length !== 1 ||
    getter.parameters.length ||
    !getter.body ||
    getter.body.statements.length !== 1
  )
    return false;
  const ret = getter.body.statements[0]!;
  if (
    ts.isReturnStatement(ret) &&
    ret.expression &&
    ts.isIdentifier(ret.expression) &&
    ret.expression.text !== "arguments" &&
    ret.expression.text !== name &&
    getter.name &&
    alias.text === ret.expression.text &&
    confined(script, body, [alias, ret.expression, getter.name, target.expression])
  )
    return true;
  return false;
}

/** A sloppy receiver can be the global object. Do not let it expose the
 * setup bindings indirectly, including through a computed property. */
function receiverEscapes(root: ts.SourceFile, bindings: ReadonlySet<string>): boolean {
  const visit = (n: ts.Node): true | undefined => {
    if (n.kind === ts.SyntaxKind.ThisKeyword) {
      const use = n.parent;
      if (ts.isBinaryExpression(use) && use.left === n && use.operatorToken.kind === ts.SyntaxKind.InstanceOfKeyword)
        return;
      if (ts.isPropertyAccessExpression(use) && !excludedGlobalKey(use.name.text) && !bindings.has(use.name.text))
        return;
      return true;
    }
    return ts.forEachChild(n, visit);
  };
  return !!visit(root);
}

function inertPrefix(
  script: ts.SourceFile,
  body: ts.SourceFile,
  prefix: readonly ts.Statement[],
  code: LiteralDynamicCodeSites,
) {
  const bindings = new Set<string>();
  let alias: ts.Identifier | undefined;
  const rest: ts.Statement[] = [];
  for (const statement of prefix) {
    if (ts.isVariableStatement(statement)) {
      for (const binding of statement.declarationList.declarations) {
        if (
          !ts.isIdentifier(binding.name) ||
          bindings.has(binding.name.text) ||
          GLOBAL_CONSTANTS.has(binding.name.text) ||
          ["Object", "Function", "eval", "globalThis", "__proto__"].includes(binding.name.text)
        )
          return;
        bindings.add(binding.name.text);
      }
      const [d] = statement.declarationList.declarations;
      if (
        d &&
        ts.isIdentifier(d.name) &&
        d.initializer &&
        ts.isCallExpression(d.initializer) &&
        !d.initializer.arguments.length &&
        ts.isCallExpression(d.initializer.expression)
      ) {
        const ctor = d.initializer.expression;
        const source = code.functionSites.get(ctor);
        const fn = source?.statements[0];
        if (
          !ts.isIdentifier(ctor.expression) ||
          ctor.expression.text !== "Function" ||
          !fn ||
          !ts.isFunctionDeclaration(fn) ||
          fn.parameters.length ||
          !fn.body ||
          fn.body.statements.length !== 1 ||
          !ts.isReturnStatement(fn.body.statements[0]!) ||
          fn.body.statements[0]!.expression?.kind !== ts.SyntaxKind.ThisKeyword ||
          statement.declarationList.flags & ts.NodeFlags.BlockScoped ||
          statement.declarationList.declarations.length !== 1
        )
          return;
        alias = d.name;
        continue;
      }
    }
    rest.push(statement);
  }
  if (
    script.statements.some((st) => ts.isFunctionDeclaration(st) && st.name && bindings.has(st.name.text)) ||
    !inertSetup(script, rest)
  )
    return;
  const { names, exact } = scriptGlobalDeclarations(script);
  if (!exact) return;
  const visible = new Set([...names, ...(code.publishingEvalSources?.get(body) ?? [])]);
  if (receiverEscapes(script, visible) || receiverEscapes(body, visible)) return;
  // An inert object literal can hold a realm reference without exposing it.
  // Self references inside its methods do not make those methods reachable.
  const privateLiterals = new Set<ts.Node>();
  for (const statement of rest) {
    if (!ts.isVariableStatement(statement)) continue;
    for (const { name, initializer } of statement.declarationList.declarations) {
      if (
        ts.isIdentifier(name) &&
        initializer &&
        ts.isObjectLiteralExpression(initializer) &&
        confined(script, body, [name], initializer)
      )
        privateLiterals.add(initializer);
    }
  }
  return { alias, privateLiterals };
}

/** One unconditional Script eval. A preceding writable own data property is
 * preserved by CreateGlobalVarBinding. The block's ordinary Set keeps its attributes. */
export function provenBlockPublication(
  script: ts.SourceFile | undefined,
  code: LiteralDynamicCodeSites,
  pristine: ((name: ts.Identifier) => boolean) | undefined,
): BlockPublication | undefined {
  if (!script || code.evalCalls.size !== 1 || !pristine) return;
  const [site, body] = [...code.evalCalls][0]!;
  const names = code.publishingEvalSources?.get(body);
  if (
    !names ||
    code.functionSites.size > 1 ||
    code.knownFunctionSites?.size ||
    !declarationsOnly(body) ||
    body.statements.some(ts.isFunctionDeclaration) ||
    !ts.isExpressionStatement(site.parent) ||
    site.parent.parent !== script
  )
    return;
  const prefix = script.statements.slice(0, script.statements.indexOf(site.parent));
  const setup = prefix.pop();
  if (!setup || !ts.isExpressionStatement(setup) || !ts.isCallExpression(setup.expression)) return;
  const { expression: method, arguments: args } = setup.expression;
  const [target, key, descriptor] = args;
  if (
    !ts.isPropertyAccessExpression(method) ||
    !ts.isIdentifier(method.expression) ||
    method.expression.text !== "Object" ||
    !pristine(method.expression) ||
    method.name.text !== "defineProperty" ||
    args.length !== 3 ||
    !target ||
    !key ||
    !ts.isStringLiteral(key) ||
    !names.has(key.text) ||
    !descriptor ||
    !writableData(key, descriptor)
  )
    return;

  const checked = inertPrefix(script, body, prefix, code);
  if (!checked) return;
  const validTarget = checked.alias
    ? readsAlias(script, body, target, checked.alias)
    : !code.functionSites.size && ts.isIdentifier(target) && target.text === "globalThis" && pristine(target);
  if (validTarget) return { site, body, definition: setup.expression, privateLiterals: checked.privateLiterals };
}
