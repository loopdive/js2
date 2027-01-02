// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * What one file of Node's own `lib/` takes from the parameters of the function Node wraps it in: the modules it
 * requires, the members of `internalBinding(...)` and of `primordials`. Read from the source, never from a run.
 */

import { ts } from "../ts-api.js";
import { PROCESS } from "./module-names.js";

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

/** The modules of `lib/` that `runtime/loader.js` answers itself: Node's loader and js2's `process`. */
const HELD_BY_LOADER: ReadonlySet<string> = new Set(["internal/bootstrap/realm", PROCESS]);

/** Whether the files of a program have the word `name` in their text. */
export type Mentions = (name: string) => boolean;

/** The words of a program that may use a hash of `crypto` as a stream. Without what arrays have too: `push`, `map`. */
const STREAM_WORDS = `addListener compose cork destroy destroyed emit end eventNames finished isPaused iterator
  listenerCount listeners off on once pause pipe pipeline prependListener prependOnceListener rawListeners read readable
  readableEnded readableFlowing readableLength removeAllListeners removeListener resume setDefaultEncoding setEncoding
  setMaxListeners uncork unpipe unshift wrap writable writableEnded writableFinished writableLength write`.split(/\s+/);

/**
 * By a stand-in or a module that {@link SETTLED} changes: the modules whose program holds Node's own file instead, because
 * they ask more of it. `words` say that they do so only in a program that has one of them in its text.
 */
const NOT_BESIDE: ReadonlyMap<string, readonly { readonly asker: string; readonly words?: readonly string[] }[]> =
  new Map([
    ["internal/process/task_queues", [{ asker: "timers" }]],
    [
      "internal/blob",
      [
        { asker: "internal/file" },
        { asker: "stream/consumers" },
        { asker: "internal/blob", words: ["Blob", "File", "openAsBlob", "createObjectURL", "resolveObjectURL"] },
      ],
    ],
    [
      "internal/url",
      [
        { asker: "url" },
        { asker: "internal/blob", words: ["resolveObjectURL"] },
        // A Node script can use the global URL without importing the public module.
        { asker: "internal/url", words: ["createObjectURL", "revokeObjectURL"] },
        // A path may be a URL.
        { asker: "internal/fs/utils", words: ["URL"] },
        { asker: "internal/socketaddress" },
        { asker: "internal/worker" },
        { asker: "_http_client" },
        { asker: "tls" },
        { asker: "internal/test_runner/test" },
      ],
    ],
    // As a module, `console` is Node's, with its class `Console`.
    ["internal/console/global", [{ asker: "console" }]],
    ["net", [{ asker: "net", words: ["cluster"] }]],
    ["internal/streams/lazy_transform", [{ asker: "stream" }, { asker: "internal/crypto/hash", words: STREAM_WORDS }]],
    [
      "internal/repl/history",
      [{ asker: "repl" }, { asker: "internal/readline/interface", words: ["onHistoryFileLoaded"] }],
    ],
  ]);

// Node binds its `console` to the outputs of `process` when it starts. A program has those only where it names them, and
// js2's own console, which prints one text as it is, writes for the others. It reports no errors.
const CONSOLE_OUTPUTS: readonly [string, string] = [
  "module.exports = require('internal/console/global');",
  `const { kBindStreamsLazy } = require('internal/console/constructor');
const nodeConsole = require('internal/console/global');
const { log, error } = console;
const writer = (print) => ({ write: (text) => print(text.slice(0, -1)), listenerCount: () => 1, removeListener() {} });
const stdout = writer(log), stderr = writer(error);
nodeConsole[kBindStreamsLazy]({
  get stdout() { return process.stdout._write ? process.stdout : stdout; },
  get stderr() { return process.stderr._write ? process.stderr : stderr; },
});
module.exports = nodeConsole;`,
];

// Node filters stack frames starting with four spaces and "at ". The IR records only the error header
// (#8686). Avoid loading vm for a replacement that cannot match. A custom stack still gets Node's filter.
const STREAM_STACK: readonly [string, string] = [
  "SideEffectFreeRegExpPrototypeSymbolReplace,\n} = require('internal/util');",
  `SideEffectFreeRegExpPrototypeSymbolReplace: filterStack,
} = require('internal/util');
function SideEffectFreeRegExpPrototypeSymbolReplace(pattern, text, replacement) {
  if (typeof text === 'string' && !primordials.StringPrototypeIncludes(text, '    at ')) return text;
  return filterStack(pattern, text, replacement);
}`,
];

/** By module, an expression with a `require` and what that is in a js2 program. */
const SETTLED: ReadonlyMap<string, readonly [string, string]> = new Map([
  ["console", CONSOLE_OUTPUTS],
  // js2's own targets, those of the global classes, answer to it too (`src/stdlib/web/events.ts`).
  ["internal/event_target", ["Symbol('kEvents')", "SymbolFor('kEvents')"]],
  ["internal/webstreams/readablestream", STREAM_STACK],
  ["internal/webstreams/writablestream", STREAM_STACK],
  // No other process started it.
  ["cluster", ["`internal/cluster/${childOrPrimary}`", "'internal/cluster/primary'"]],
  // It asks for the servers of a cluster only where the program has one.
  ["net", ["cluster = require('cluster')", "cluster = { isPrimary: true }"]],
  // js2 has one platform (`runtime/process.js`), and `win32` has 900 lines.
  ["path", ["module.exports = isWindows ? win32 : posix", "module.exports = posix"]],
  // Its lines are in memory, and only a REPL keeps them in a file.
  ["internal/repl/history", ["require('fs')", "{}"]],
  // `process.argv0` is "node" (`runtime/process.js`).
  ["internal/process/warning", ["require('path').basename(process.argv0 || 'node', '.exe')", "'node'"]],
  // The key is one of V8's own, which no other object shows and no proxy hears of.
  [
    "internal/vm",
    ["object[contextify_context_private_symbol] !== undefined", "internalBinding('contextify').isContext(object)"],
  ],
  // It starts other programs, which a command cannot. A call says what is missing.
  [
    "test",
    [
      "const { run } = require('internal/test_runner/runner')",
      "const run = (options) => require('internal/test_runner/runner').run(options)",
    ],
  ],
  // No option names a reporter, so that it is Node's first choice.
  [
    "internal/test_runner/utils",
    ["require(builtinPath)", "name === 'spec' ? require('internal/test_runner/reporter/spec') : require(builtinPath)"],
  ],
  // Only a file of snapshots runs as a script of its own.
  [
    "internal/test_runner/snapshot",
    [
      "const { createContext, runInContext } = require('vm')",
      "const createContext = (context) => require('vm').createContext(context), runInContext = (source, context) => require('vm').runInContext(source, context)",
    ],
  ],
]);

/** Node's `lib/` and js2's part of Node, each file read once. */
export abstract class LibraryFiles {
  private readonly files = new Map<string, LibraryFile | undefined>();

  /** The text of the module `id`: Node's file, or js2's that stands for it. */
  protected abstract text(id: string, standIn: boolean): string | undefined;

  /** js2's part of Node: `loader`, `process`, `bindings/util`. */
  abstract runtime(name: string): string | undefined;

  /** The names of js2's bindings. */
  abstract bindingNames(): readonly string[];

  /** The ids of every module of `lib/`. */
  abstract ids(): readonly string[];

  /** `lib/internal/per_context/primordials.js`. */
  abstract primordialsSource(): string;

  /** The file of the module `id` (`path`, `internal/util`), or undefined when Node has none. */
  file(id: string, nodesOwn = false): LibraryFile | undefined {
    const key = `${id}:${nodesOwn}`;
    if (!this.files.has(key)) {
      const nodes = this.text(id, false);
      const standIn = nodesOwn ? undefined : this.text(id, true);
      const text = nodesOwn ? nodes : (standIn ?? nodes?.replace(...(SETTLED.get(id) ?? ["", ""])));
      this.files.set(key, text === undefined ? undefined : libraryFacts(id, text, standIn !== undefined));
    }
    return this.files.get(key);
  }

  /** The files that run when the modules `ids` load, themselves included, in the order Node first enters them. */
  loadClosure(ids: readonly string[]): LibraryFile[] {
    const { files, missing } = this.closure(ids);
    if (missing.length > 0) throw new Error(`Node's lib has no module ${missing.join(", ")}`);
    return files;
  }

  /**
   * The same, with the ids `lib/` has no file for: Node takes `internal/deps/` from another directory. What the files of
   * `cut` load is less than what Node's own do.
   */
  closure(
    ids: readonly string[],
    mentions: Mentions = () => true,
    cut: ReadonlyMap<string, LibraryFile> = new Map(),
    nodesOwn: ReadonlySet<string> = new Set(),
  ): { readonly files: LibraryFile[]; readonly missing: string[] } {
    const entered = new Map<string, LibraryFile | undefined>();
    const enter = (id: string): void => {
      if (HELD_BY_LOADER.has(id) || entered.has(id)) return;
      const file = this.file(id, nodesOwn.has(id));
      entered.set(id, file);
      for (const { name, lazy } of (cut.get(id) ?? file)?.requires ?? []) if (!lazy) enter(name);
    };
    for (const id of ids) enter(id);
    const replaced = [...NOT_BESIDE].flatMap(([id, askers]) =>
      askers.some(({ asker, words }) => entered.has(asker) && (words === undefined || words.some(mentions))) &&
      !nodesOwn.has(id)
        ? [id]
        : [],
    );
    if (replaced.length > 0) return this.closure(ids, mentions, cut, new Set([...nodesOwn, ...replaced]));
    return {
      files: [...entered.values()].filter((file) => file !== undefined),
      missing: [...entered].flatMap(([id, file]) => (file ? [] : [id])),
    };
  }
}
