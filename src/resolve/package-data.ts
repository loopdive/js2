// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10926) Text files of an installed package that its code names by a constant path from its own folder: jsdom its style
 * sheet, with `fs.readFileSync(path.resolve(__dirname, "../default-stylesheet.css"))`. They are as much a part of the package as
 * the modules it loads. A program with a private filesystem has no other way to them. Files of the program itself and
 * hidden ones stay out: one of those can hold what its author does not want in the output (`.env`).
 */
import * as path from "path";
import { isWrapperName, memberName, wrapperNames } from "../cjs-wrapper-names.js";
import { getDefaultEnvironment } from "../env.js";
import { constantStringValue } from "../shared/literal-string-value.js";
import { ts } from "../ts-api.js";
import { installation } from "./dependency-filenames.js";

const PATHS: ReadonlyMap<string | undefined, (...parts: string[]) => string> = new Map([
  ["join", path.join],
  ["resolve", path.resolve],
  ["normalize", path.normalize],
]);

/** The path that `node` makes of a folder. */
interface MadePath {
  readonly node: ts.Node;
  readonly path: string;
}

const calleeName = (callee: ts.Expression): string | undefined =>
  ts.isIdentifier(callee) ? callee.text : memberName(callee);

/** What is called with `node` as its first argument. */
function calleeWith(node: ts.Node): ts.Expression | undefined {
  const call = node.parent;
  return ts.isCallExpression(call) && call.arguments[0] === node ? call.expression : undefined;
}

/** The path that the code makes of `folder`, which `dirname` (a use of `__dirname`) stands for, as far as it is constant. */
export function pathMadeOf(dirname: ts.Node, folder: string): MadePath {
  const fold = (node: ts.Node): string | undefined => constantStringValue(node as ts.Expression, known);
  const known = (node: ts.Node): string | undefined => {
    if (node === dirname) return folder;
    if (ts.isTemplateExpression(node)) {
      const parts = node.templateSpans.map(({ expression }) => fold(expression));
      return parts.includes(undefined)
        ? undefined
        : node.head.text + node.templateSpans.map(({ literal }, at) => parts[at] + literal.text).join("");
    }
    if (!ts.isCallExpression(node)) return undefined;
    const { expression: callee, arguments: given } = node;
    const make = PATHS.get(calleeName(callee));
    const parts = given.map(fold);
    return parts.includes(undefined) ? undefined : make?.(...(parts as string[]));
  };
  const around = ({ parent }: ts.Node): ts.Node => (ts.isTemplateSpan(parent) ? parent.parent : parent);
  let made = { node: dirname, path: folder };
  for (let node = dirname, value = fold(node); value !== undefined; node = around(node), value = fold(node))
    made = { node, path: value };
  return made;
}

/**
 * The names in calls such as `require(path.join(__dirname, "../lib"))` of a CommonJS file in `folder`, in the order of
 * the text. The program still evaluates the argument, so a name only says which module such a call can load.
 */
export function pathsRequired(source: ts.SourceFile, folder: string): string[] {
  return wrapperNames(source).unsupported.flatMap(({ what, node: use }) => {
    if (what !== "__dirname") return [];
    const { node, path } = pathMadeOf(use, folder);
    const callee = calleeWith(node);
    return callee && isWrapperName(callee, "require", source) ? [path] : [];
  });
}

/**
 * The name that the program, which knows `file` as `filename`, has for `target` if both are of one installed package.
 * Hidden files (`.env`, `.git/config`) have none.
 */
export function nameBeside(
  filename: string,
  file: string,
  target: string,
  canonicalize: (file: string) => string,
): string | undefined {
  const root = installation(file)?.root;
  if (root === undefined || installation(target)?.root !== root || canonicalize(target) !== target) return undefined;
  if (/[\\/]\./.test(target.slice(root.length))) return undefined;
  const relative = path.relative(path.dirname(file), target).split(path.sep).join("/");
  return path.posix.resolve(path.posix.dirname(filename), relative);
}

const LISTS: ReadonlySet<string | undefined> = new Set(["readdir", "readdirSync", "opendir", "opendirSync"]);

/** The files below `folder`, without hidden ones, links and installed packages. */
function filesBelow(folder: string): string[] {
  let entries;
  try {
    entries = getDefaultEnvironment().fs!.readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    if (entry.name.startsWith(".") || entry.name === "node_modules") return [];
    const file = path.join(folder, entry.name);
    return entry.isDirectory() ? filesBelow(file) : entry.isFile() ? [file] : [];
  });
}

/** What the package of `file` has at a made path: all of a folder whose names the code reads (#11056), or the one file. */
export function filesAt({ node, path: made }: MadePath, file: string): string[] {
  const target = path.normalize(made);
  const callee = calleeWith(node);
  if (!callee || !LISTS.has(calleeName(callee))) return [target];
  const root = installation(file)?.root;
  return root !== undefined && (target + path.sep).startsWith(root + path.sep) ? filesBelow(target) : [];
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The text of `file`, undefined where it is none (private files hold text) or hidden (`.env`, `.npmrc`). */
export function packageText(file: string): string | undefined {
  if (path.basename(file).startsWith(".")) return undefined;
  try {
    return UTF8.decode(getDefaultEnvironment().fs!.readFileSync(file));
  } catch {
    return undefined;
  }
}
