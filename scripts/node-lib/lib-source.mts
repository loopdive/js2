// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What one file of Node's own `lib/` takes from the parameters of the function Node wraps it in: the modules it
 * requires, the members of `internalBinding(...)` and of `primordials`. Read from the source, never from a run.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { ts } from "../../src/ts-api.ts";

/** Stands for the unknown module of `require(name)`. */
export const COMPUTED_SPECIFIER = "(computed specifier)";

export interface LibraryUse {
  /** A module id, a binding name. */
  readonly name: string;
  /** Inside a function: the module loads without it. */
  readonly lazy: boolean;
}

/** `lazy` also inside a branch of an `if`: most of those ask `internalBinding('config')` what Node was built with. */
export interface BindingUse extends LibraryUse {
  /** The members read where the binding is asked for; empty when it is kept whole. */
  readonly members: readonly string[];
}

/** `defineLazyProperties(module.exports, '<name>', ['<member>'])`: exports that load another module at their first use. */
export interface LazyExports {
  readonly name: string;
  readonly members: readonly string[];
}

export interface LibraryFile {
  readonly id: string;
  /** js2's own file (`runtime/lib/`) in place of Node's, a part of js2 as a binding is (`program.mts`). */
  readonly standIn: boolean;
  readonly text: string;
  readonly lines: number;
  readonly requires: readonly LibraryUse[];
  readonly lazyExports: readonly LazyExports[];
  readonly bindings: readonly BindingUse[];
  readonly primordials: readonly string[];
  /** The members of `process` it reads. */
  readonly process: readonly string[];
  /** The command-line options it asks the value of. */
  readonly options: readonly string[];
}

/** The members `pattern` reads, one of a member's own as `a.b`. */
const patternMembers = (pattern: ts.ObjectBindingPattern): string[] =>
  pattern.elements.flatMap((element) => {
    const name = (element.propertyName ?? element.name).getText();
    if (!ts.isObjectBindingPattern(element.name)) return name;
    return [name, ...patternMembers(element.name).map((member) => `${name}.${member}`)];
  });

/** The members a use of an object reads: `const { a, b: { c } } = <node>` or `<node>.b.c`, as `a`, `b` and `b.c`. */
function membersRead(node: ts.Expression): string[] {
  const { parent } = node;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    const { text } = parent.name;
    return [text, ...membersRead(parent).map((member) => `${text}.${member}`)];
  }
  if (ts.isVariableDeclaration(parent) && parent.initializer === node && ts.isObjectBindingPattern(parent.name))
    return patternMembers(parent.name);
  if (ts.isBinaryExpression(parent) && parent.right === node && ts.isObjectLiteralExpression(parent.left))
    return parent.left.properties.flatMap((property) => (property.name ? property.name.getText() : []));
  return [];
}

const isCallOf = (node: ts.Node, callee: string): node is ts.CallExpression =>
  ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === callee;

function literalArgument(node: ts.Node, callee: string): string | undefined {
  const [argument] = isCallOf(node, callee) ? node.arguments : [];
  return argument && ts.isStringLiteralLike(argument) ? argument.text : undefined;
}

/** The lazy exports `node` defines. */
function lazyExportsOf(node: ts.Node): LazyExports[] {
  if (!isCallOf(node, "defineLazyProperties")) return [];
  const [, name, members] = node.arguments;
  if (!name || !ts.isStringLiteralLike(name) || !members || !ts.isArrayLiteralExpression(members)) return [];
  return [{ name: name.text, members: members.elements.filter(ts.isStringLiteralLike).map(({ text }) => text) }];
}

export function libraryFacts(id: string, text: string, standIn = false): LibraryFile {
  const source = ts.createSourceFile(`${id}.js`, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const requires = new Map<string, boolean>();
  const bindings = new Map<string, { lazy: boolean; members: Set<string> }>();
  const members = { primordials: new Set<string>(), process: new Set<string>() };
  const options = new Set<string>();
  const lazyExports: LazyExports[] = [];
  const visit = (node: ts.Node, lazy: boolean, inBranch: boolean): void => {
    if (isCallOf(node, "require")) {
      const required = literalArgument(node, "require") ?? COMPUTED_SPECIFIER;
      requires.set(required, lazy && requires.get(required) !== false);
    }
    const binding = literalArgument(node, "internalBinding");
    if (binding !== undefined) {
      const known = bindings.get(binding) ?? { lazy: true, members: new Set<string>() };
      known.lazy &&= lazy || inBranch;
      for (const member of membersRead(node as ts.Expression)) known.members.add(member);
      bindings.set(binding, known);
    }
    lazyExports.push(...lazyExportsOf(node));
    const option = literalArgument(node, "getOptionValue");
    if (option !== undefined) options.add(option);
    if (ts.isIdentifier(node) && (node.text === "primordials" || node.text === "process"))
      for (const member of membersRead(node)) members[node.text].add(member);
    ts.forEachChild(node, (child) =>
      visit(child, lazy || ts.isFunctionLike(node), inBranch || (ts.isIfStatement(node) && child !== node.expression)),
    );
  };
  visit(source, false, false);
  return {
    id,
    standIn,
    text,
    lines: text.split("\n").length - 1,
    requires: [...requires].map(([name, lazy]) => ({ name, lazy })),
    lazyExports,
    bindings: [...bindings].map(([name, { lazy, members }]) => ({ name, lazy, members: [...members] })),
    // `globalThis: { Float16Array }` is a read of the global object, not of another primordial.
    primordials: [...members.primordials].filter((member) => !member.includes(".")),
    process: [...members.process],
    options: [...options],
  };
}

/** js2's own files that stand for one of `lib/`, under the same ids. */
const STAND_INS = fileURLToPath(new URL("runtime/lib/", import.meta.url));

/** By a stand-in: the public module whose program holds Node's own file instead, because there it is more than asked. */
const NOT_BESIDE: ReadonlyMap<string, string> = new Map([
  ["internal/process/task_queues", "timers"],
  ["internal/url", "url"],
]);

/** The files of a Node checkout's `lib/`, each read once. */
export class NodeLibrary {
  private readonly files = new Map<string, LibraryFile | undefined>();

  constructor(readonly checkout: string) {}

  /** The file of the module `id` (`path`, `internal/util`), or undefined when Node has none. */
  file(id: string, standIn = existsSync(join(STAND_INS, `${id}.js`))): LibraryFile | undefined {
    const path = join(standIn ? STAND_INS : join(this.checkout, "lib"), `${id}.js`);
    if (!this.files.has(path))
      this.files.set(path, existsSync(path) ? libraryFacts(id, readFileSync(path, "utf8"), standIn) : undefined);
    return this.files.get(path);
  }

  primordialsSource(): string {
    return readFileSync(join(this.checkout, "lib/internal/per_context/primordials.js"), "utf8");
  }

  /** The ids of every module of `lib/`. */
  ids(): string[] {
    return readdirSync(join(this.checkout, "lib"), { recursive: true, encoding: "utf8" })
      .filter((path) => path.endsWith(".js"))
      .map((path) => path.slice(0, -".js".length))
      .sort();
  }

  /** The files that run when the modules `ids` load, themselves included, in the order Node first enters them. */
  loadClosure(ids: readonly string[]): LibraryFile[] {
    const { files, missing } = this.closure(ids);
    if (missing.length > 0) throw new Error(`Node's lib has no module ${missing.join(", ")}`);
    return files;
  }

  /** The same, with the ids `lib/` has no file for: Node takes `internal/deps/` from another directory. */
  closure(
    ids: readonly string[],
    nodesOwn: ReadonlySet<string> = new Set(),
  ): { readonly files: LibraryFile[]; readonly missing: string[] } {
    const entered = new Map<string, LibraryFile | undefined>();
    const enter = (id: string): void => {
      if (entered.has(id)) return;
      const file = nodesOwn.has(id) ? this.file(id, false) : this.file(id);
      entered.set(id, file);
      for (const { name, lazy } of file?.requires ?? []) if (!lazy) enter(name);
    };
    for (const id of ids) enter(id);
    const replaced = [...NOT_BESIDE].flatMap(([id, beside]) => (entered.has(beside) && !nodesOwn.has(id) ? [id] : []));
    if (replaced.length > 0) return this.closure(ids, new Set([...nodesOwn, ...replaced]));
    return {
      files: [...entered.values()].filter((file) => file !== undefined),
      missing: [...entered].flatMap(([id, file]) => (file ? [] : [id])),
    };
  }
}
