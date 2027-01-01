// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Candidate strings for a computed module request. Never replace the argument by a prediction.
 * The original code runs and the loader checks its result against the linked names. */
import type { ForwardedRequests } from "../resolve/node-import-arguments.js";
import type * as path from "path";
import { isLocalResolve, lookupDirectories } from "./cjs-lookup-paths.js";
import { isComputedCall, memberName } from "./cjs-wrapper-names.js";
import { bindingScope, bindsBelow, unwrittenBindingOf, resolvesToSourceBinding } from "../../ir/analysis/ast-scope.js";
import { nodeLocation } from "../../shared/contracts/virtual-filename.js";
import { importMetaURL, isImportMeta } from "../../shared/new-target-reads.js";
import { ts } from "../../ts-api.js";

import {
  destructuredMember,
  importedId,
  requestBuilders,
  requestInitializer,
  type Builder,
  type BuilderContext,
} from "./cjs-request-builders.js";
import { dataNames, firstCallbackValues, REQUEST_LIMIT as LIMIT, type ReadJson } from "./cjs-request-data.js";
export { importedId };

export interface RequestContext extends BuilderContext {
  readonly moduleEval?: string;
  readonly forwarded?: ForwardedRequests;
  readonly readJson?: ReadJson;
  readonly inputs?: ReadonlyMap<ts.ParameterDeclaration, readonly ts.Expression[]>;
  readonly created?: {
    readonly directories: ReadonlyMap<ts.CallExpression, readonly string[][]>;
    readonly forwarded: ReadonlySet<ts.ParameterDeclaration>;
    parents(call: ts.CallExpression, kind: "paths" | "resolve"): readonly string[] | undefined;
  };
  readonly filename: (file: string) => string | undefined;
  readonly paths: typeof path.posix;
  /** Only import and createRequire accept URL objects. Ordinary require still needs a string. */
  readonly url?: () => typeof import("node:url") | null;
  /** Initial guest working directory. Runtime dispatch still checks the computed argument. */
  readonly cwd?: string;
}

type Choices = readonly string[];
type Bindings = Map<string, { scope: Builder; value: string | string[] }>;

function argumentOf(use: ts.Identifier, env: Bindings) {
  const binding = env.get(use.text);
  if (binding && bindingScope(use) === binding.scope) return binding.value;
}
const MAX_LENGTH = 4096;

function literal(node: ts.Expression) {
  return ts.isIdentifier(node) ? (requestInitializer(node) ?? node) : node;
}

/** Read exactly one data property. Unknown spreads or getters can change the lookup. */
export function pathsArgument(options: ts.Expression) {
  const object = literal(options);
  if (!ts.isObjectLiteralExpression(object) || object.properties.length !== 1) return;
  const property = object.properties[0]!;
  if (
    !(ts.isPropertyAssignment(property) || ts.isShorthandPropertyAssignment(property)) ||
    !(ts.isIdentifier(property.name) || ts.isStringLiteral(property.name)) ||
    property.name.text !== "paths"
  )
    return;
  return ts.isPropertyAssignment(property) ? property.initializer : property.name;
}

/** Resolve only the global URL constructor or bindings from the builtin URL module. */
function urlBinding(callee: ts.Expression) {
  const builtin = (name?: string) => name === "url" || name === "node:url";
  const member = memberName(callee);
  const local =
    ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee) ? callee.expression : callee;
  if (member && builtin(importedId(local))) return member;
  const source = callee.getSourceFile();
  if (!ts.isIdentifier(local) || bindsBelow(local, source)) return;
  if (!member && local.text === "URL" && !resolvesToSourceBinding(local)) return "URL";
  for (const statement of source.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier) &&
      builtin(statement.moduleSpecifier.text)
    ) {
      const clause = statement.importClause;
      if (!clause || clause.isTypeOnly) continue;
      const names = clause.namedBindings;
      if (
        member &&
        (clause.name?.text === local.text || (names && ts.isNamespaceImport(names) && names.name.text === local.text))
      )
        return member;
      if (!member && names && ts.isNamedImports(names))
        for (const item of names.elements)
          if (!item.isTypeOnly && item.name.text === local.text) return (item.propertyName ?? item.name).text;
    }
  }
  if (!member) {
    const ref = destructuredMember(local);
    if (ref && builtin(importedId(ref.object))) return ref.key;
  }
}

function urlValues(context: RequestContext, callee: ts.Expression, rows: string[][], construct = false) {
  if (!context.url) return;
  const name = urlBinding(callee);
  if (construct ? name !== "URL" : name !== "pathToFileURL" && name !== "fileURLToPath") return;
  const url = context.url();
  if (!url) return;
  try {
    if (construct && rows.every((args) => args.length === 1 || args.length === 2))
      return rows.map(([value, base]) => new url.URL(value!, base).href);
    if (!rows.every((args) => args.length === 1)) return;
    if (name === "fileURLToPath") return rows.map(([value]) => url.fileURLToPath(value!));
    if (name === "pathToFileURL" && rows.every(([value]) => context.paths.isAbsolute(value!)))
      return rows.map(([value]) => url.pathToFileURL(value!).href);
  } catch {
    // Invalid inputs are evaluated and reported by the original guest call.
    return;
  }
}

/** The budget applies to one request, including all concatenations and calls into helpers. */
class RequestValues {
  private remaining = 256;
  constructor(private readonly context: RequestContext) {}

  private list(nodes: readonly ts.Expression[], env: Bindings): string[][] | undefined {
    if (nodes.length > LIMIT) return;
    let rows: string[][] = [[]];
    for (const node of nodes) {
      if (ts.isSpreadElement(node)) {
        const rest = ts.isIdentifier(node.expression) && argumentOf(node.expression, env);
        if (!Array.isArray(rest) || rows[0]!.length + rest.length > LIMIT) return;
        for (const row of rows) row.push(...rest);
        continue;
      }
      const values = this.values(node, env);
      if (!values?.length || rows[0]!.length >= LIMIT || rows.length * values.length > LIMIT) return;
      rows = rows.flatMap((row) => values.map((value) => [...row, value]));
    }
    return rows;
  }

  values(node: ts.Expression, env: Bindings): Choices | undefined {
    if (--this.remaining < 0) return;
    const values = this.candidates(node, env);
    if (values?.every((value) => value.length <= MAX_LENGTH)) return values;
  }

  /** A non-escaping local function can pass names from its callers to
   * require or to a path helper. One unknown caller invalidates the set. */
  private parameter(use: ts.Identifier): Choices | undefined {
    const param = unwrittenBindingOf(use);
    if (!param || !ts.isParameter(param) || param.dotDotDotToken || param.initializer) return;
    const inputs = this.context.inputs?.get(param) ?? firstCallbackValues(use, param);
    if (inputs) {
      if (inputs.length > LIMIT || this.context.created?.forwarded.has(param)) return;
      const names = new Set<string>();
      for (const value of inputs) {
        const choices = this.values(value, new Map());
        if (!choices) return;
        for (const name of choices) names.add(name);
        if (names.size > LIMIT) return;
      }
      return [...names];
    }
    const fn = param.parent;
    if (
      !ts.isFunctionDeclaration(fn) ||
      !fn.name ||
      !ts.isSourceFile(fn.parent) ||
      ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Export
    )
      return;
    const at = fn.parameters.indexOf(param),
      source = fn.parent,
      name = fn.name;
    const choices = new Set<string>();
    const unknown = (node: ts.Node): true | undefined => {
      if (!ts.isIdentifier(node) || node === name || node.text !== name.text || bindsBelow(node, source))
        return ts.forEachChild(node, unknown);
      const call = node.parent;
      if (
        !ts.isCallExpression(call) ||
        call.expression !== node ||
        call.arguments.length <= at ||
        call.arguments.slice(0, at + 1).some(ts.isSpreadElement)
      )
        return true;
      const values = this.values(call.arguments[at]!, new Map());
      if (!values) return true;
      for (const value of values) choices.add(value);
      if (choices.size > LIMIT) return true;
    };
    if (!unknown(source) && choices.size) return [...choices];
  }

  /** Preserve order and duplicates. A non-string is validated by the guest at the original call. */
  directories(options: ts.Expression, env: Bindings) {
    const value = pathsArgument(options);
    if (!value) return;
    const list = literal(value);
    if (!ts.isArrayLiteralExpression(list) || list.elements.length > LIMIT || list.elements.some(ts.isSpreadElement))
      return;
    return this.list(list.elements, env) ?? [];
  }

  private candidates(node: ts.Expression, env: Bindings): Choices | undefined {
    if (ts.isStringLiteralLike(node)) return [node.text];
    if (ts.isParenthesizedExpression(node)) return this.values(node.expression, env);
    const file = node.getSourceFile().fileName;
    if (
      ts.isPropertyAccessExpression(node) &&
      isImportMeta(node.expression) &&
      (node.name.text === "dirname" || node.name.text === "filename" || node.name.text === "url")
    ) {
      const guest = this.context.filename(file);
      if (!guest) return;
      const { filename, evalModule } = nodeLocation(guest, false, this.context.moduleEval === file);
      if (node.name.text === "url") return [importMetaURL(filename, evalModule)];
      return [node.name.text === "filename" ? filename : this.context.paths.dirname(filename)];
    }
    if (ts.isIdentifier(node)) {
      const bound = argumentOf(node, env);
      if (typeof bound === "string") return [bound];
      const init = requestInitializer(node);
      if (init) return this.values(init, env);
      if (
        (node.text === "__filename" || node.text === "__dirname") &&
        !ts.isExternalModule(node.getSourceFile()) &&
        !resolvesToSourceBinding(node)
      ) {
        const filename = this.context.filename(file);
        if (filename) return [node.text === "__filename" ? filename : this.context.paths.dirname(filename)];
      }
      return this.parameter(node) ?? this.data(node, env);
    }
    if (ts.isConditionalExpression(node)) {
      const yes = this.values(node.whenTrue, env),
        no = this.values(node.whenFalse, env);
      if (yes && no && yes.length + no.length <= LIMIT) return [...new Set([...yes, ...no])];
      return;
    }
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.CommaToken)
      return this.values(node.right, env);
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
      return this.list([node.left, node.right], env)?.map((parts) => parts.join(""));
    if (ts.isTemplateExpression(node) && node.end - node.pos <= MAX_LENGTH)
      return this.list(
        node.templateSpans.map((span) => span.expression),
        env,
      )?.map((parts) => parts.reduce((s, v, i) => s + v + node.templateSpans[i]!.literal.text, node.head.text));
    if (ts.isPropertyAccessExpression(node) && node.name.text === "sep" && isPath(importedId(node.expression)))
      return [this.context.paths.sep];
    if (ts.isElementAccessExpression(node)) {
      const table = literal(node.expression);
      if (ts.isCallExpression(table)) {
        const dirs = lookupDirectories(table, this.context, (arg) => this.values(arg, env));
        if (dirs?.size) return [...dirs];
      }
    }
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node) || ts.isCallExpression(node)) {
      const names = this.data(node, env);
      if (names) return names;
    }
    if (
      this.context.url &&
      ts.isPropertyAccessExpression(node) &&
      (node.name.text === "href" || node.name.text === "pathname")
    ) {
      const base = literal(node.expression);
      if (
        !(ts.isNewExpression(base) && urlBinding(base.expression) === "URL") &&
        !(ts.isCallExpression(base) && urlBinding(base.expression) === "pathToFileURL")
      )
        return;
      const urls = this.values(base, env);
      const url = this.context.url();
      if (url && urls) return node.name.text === "href" ? urls : urls.map((value) => new url.URL(value).pathname);
      return;
    }
    if (this.context.url && ts.isNewExpression(node) && node.arguments) {
      const rows = this.list(node.arguments, env);
      if (rows) return urlValues(this.context, node.expression, rows, true);
    }
    if (ts.isCallExpression(node)) return this.call(node, env);
  }

  private data(node: ts.Expression, env: Bindings) {
    return dataNames(node, (part) => this.values(part, env), this.context.readJson);
  }

  private call(call: ts.CallExpression, env: Bindings): Choices | undefined {
    const file = call.getSourceFile().fileName;
    let callee: ts.Expression = call.expression;
    let args: string[][] | undefined;
    if (
      this.context.cwd &&
      !call.arguments.length &&
      ts.isPropertyAccessExpression(callee) &&
      ts.isIdentifier(callee.expression) &&
      callee.expression.text === "process" &&
      callee.name.text === "cwd" &&
      !resolvesToSourceBinding(callee.expression)
    )
      return [this.context.cwd];
    const parents = this.context.created?.parents(call, "resolve");
    const alternatives = this.context.created?.directories.get(call);
    const search =
      call.arguments.length === 2 && (parents || memberName(callee) === "resolve")
        ? (alternatives ?? this.directories(call.arguments[1]!, env))
        : undefined;
    if (
      search &&
      (!search.length || (!parents && search.some((list) => list.some((dir) => !this.context.paths.isAbsolute(dir)))))
    )
      return;
    if (ts.isPropertyAccessExpression(callee) && callee.getText() === "Reflect.apply") {
      if (!ts.isIdentifier(callee.expression) || resolvesToSourceBinding(callee.expression)) return;
      const [fn, , spread] = call.arguments;
      if (!fn || !spread || !ts.isIdentifier(spread)) return;
      const rest = argumentOf(spread, env);
      if (!Array.isArray(rest)) return;
      callee = fn;
      args = [rest];
    } else args = this.list(search ? [call.arguments[0]!] : call.arguments, env);
    if (!args) {
      // A function argument cannot be represented as a request string.
      // Its calls already carry their own parent. Resolve other parameters
      // from their original call sites when the return expression needs them.
      const refs = this.context.created?.forwarded;
      if (refs?.size) return this.builderValues(callee, [undefined], refs);
      return;
    }
    const member = memberName(callee);
    const object =
      ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee) ? callee.expression : callee;
    if (args[0]!.length === 1 && (parents || isLocalResolve(callee))) {
      const files = parents ?? [file];
      if (args.length * files.length * (search?.length ?? 1) > LIMIT) return;
      const directories = search?.map((list) =>
        list.map((dir) => this.context.paths.resolve(this.context.cwd ?? "/", dir)),
      );
      const paths = files.flatMap((parent) =>
        args.flatMap(([name]) => (directories ?? [undefined]).map((dirs) => this.context.resolve(parent, name!, dirs))),
      );
      if (alternatives) return paths.filter((name): name is string => name !== undefined);
      return paths.every((name): name is string => name !== undefined) ? paths : undefined;
    }
    if (search) return;
    // Quoted string literals can form another request inside a data URL.
    // The guest still evaluates the call and checks the actual specifier.
    if (
      member === "stringify" &&
      ts.isIdentifier(object) &&
      object.text === "JSON" &&
      !resolvesToSourceBinding(object) &&
      args.every((row) => row.length === 1)
    )
      return args.map(([value]) => JSON.stringify(value));
    if (member === "join" && args.length === 1 && args[0]!.length === 1) {
      const separator = args[0]![0];
      if (ts.isArrayLiteralExpression(object))
        return this.list(object.elements, env)?.map((values) => values.join(separator));
      const rest = ts.isIdentifier(object) && argumentOf(object, env);
      if (Array.isArray(rest)) return [rest.join(separator)];
    }
    // Only read the ends of a fresh split. A stored array can be mutated before use.
    if (
      (member === "pop" || member === "shift") &&
      !call.arguments.length &&
      ts.isCallExpression(object) &&
      ts.isPropertyAccessExpression(object.expression) &&
      object.expression.name.text === "split" &&
      object.arguments.length === 1
    ) {
      const rows = this.list([object.expression.expression, object.arguments[0]!], env);
      if (rows?.every(([value, sep]) => value || sep))
        return rows.map(([value, sep]) => {
          const parts = value!.split(sep!);
          return (member === "pop" ? parts[parts.length - 1] : parts[0])!;
        });
    }
    if (member === "replace" && args[0]!.length === 2) {
      const values = this.values(object, env);
      if (values && values.length * args.length <= LIMIT)
        return values.flatMap((value) => args.map(([find, replacement]) => value.replace(find!, replacement!)));
    }
    const id = importedId(object);
    const { paths } = this.context;
    const urls = urlValues(this.context, callee, args);
    if (urls) return urls;
    if (isPath(id)) {
      if (member === "relative" && args.every((v) => v.length === 2 && v.every((p) => paths.isAbsolute(p))))
        return args.map(([a, b]) => paths.relative(a!, b!));
      if (member === "join") return args.map((parts) => paths.join(...parts));
      if (member === "resolve" && args.every((parts) => parts.some((part) => paths.isAbsolute(part))))
        return args.map((parts) => paths.resolve(...parts));
      return;
    }
    return this.builderValues(callee, args);
  }

  private builderValues(
    callee: ts.Expression,
    args: (string[] | undefined)[],
    refs?: ReadonlySet<ts.ParameterDeclaration>,
  ) {
    const all = new Set<string>();
    for (const fn of requestBuilders(callee, this.context)) {
      if (!fn.body || (refs && !fn.parameters.some((param) => refs.has(param)))) continue;
      for (const parts of args) {
        if (--this.remaining < 0) return;
        const values = this.invoke(fn, parts);
        if (!values) continue;
        for (const value of values) all.add(value);
        if (all.size > LIMIT) return;
      }
    }
    return all.size ? [...all] : undefined;
  }

  private invoke(fn: Builder, args?: string[]): Choices | undefined {
    const env: Bindings = new Map();
    if (args)
      for (const [i, param] of fn.parameters.entries()) {
        if (--this.remaining < 0 || !ts.isIdentifier(param.name)) return;
        const value = param.dotDotDotToken ? args.slice(i) : args[i];
        if (value === undefined) return;
        env.set(param.name.text, { scope: fn, value });
      }
    const body = fn.body!;
    if (!ts.isBlock(body)) return this.values(body, env);
    // A branch can return before the final statement. Only the original
    // function chooses a path. Inner functions own their own returns.
    const results = new Set<string>();
    const collect = (node: ts.Node): true | undefined => {
      if (--this.remaining < 0) return true;
      if (ts.isReturnStatement(node)) {
        const choices = node.expression && this.values(node.expression, env);
        if (choices) for (const value of choices) results.add(value);
        return results.size > LIMIT ? true : undefined;
      }
      if (!ts.isFunctionLike(node) && !ts.isClassLike(node) && !ts.isExpression(node))
        return ts.forEachChild(node, collect);
    };
    for (const statement of body.statements) {
      if (collect(statement)) return;
      if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) break;
      if (!ts.isExpressionStatement(statement) || !ts.isCallExpression(statement.expression)) continue;
      const call = statement.expression;
      const access = call.expression;
      if (!ts.isPropertyAccessExpression(access) || !ts.isIdentifier(access.expression)) continue;
      const rest = argumentOf(access.expression, env);
      if (!Array.isArray(rest)) continue;
      const rows = this.list(call.arguments, env);
      if (rows?.length !== 1 || rest.length + rows[0]!.length > LIMIT) return;
      if (access.name.text === "unshift") rest.unshift(...rows[0]!);
      else if (access.name.text === "push") rest.push(...rows[0]!);
      else return;
    }
    return results.size ? [...results] : undefined;
  }
}

const isPath = (id: string | undefined) => id === "path" || id === "node:path";

/** Direct, one-argument require.resolve calls only. A paths option changes
 * the starting directories and cannot be answered by an ordinary lookup. */
export function lookupCall(access: ts.Node): ts.CallExpression | undefined {
  if (
    !(ts.isPropertyAccessExpression(access) || ts.isElementAccessExpression(access)) ||
    memberName(access) !== "resolve" ||
    ts.isOptionalChain(access) ||
    !isComputedCall(access)
  )
    return;
  return access.parent.arguments.length === 1 ? access.parent : undefined;
}

export function requestValues(argument: ts.Expression, context: RequestContext): Choices | undefined {
  const known = context.forwarded?.lookup(argument);
  if (known) return known;
  const values = new RequestValues(context).values(argument, new Map());
  // An empty set means parsing or argument validation fails before lookup.
  // Preserve the argument and its guard even though there is no file edge.
  if (values) return [...new Set(values)];
  context.forwarded?.defer(argument, context);
}

export function requestDirectories(options: ts.Expression, context: RequestContext) {
  return new RequestValues(context).directories(options, new Map());
}
