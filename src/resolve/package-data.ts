// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10926) Text files that an installed package reads beside its own code: jsdom its style sheet, with
 * `fs.readFileSync(path.resolve(__dirname, "../default-stylesheet.css"))`. They are as much a part of the package as
 * the modules it loads. A program with a private filesystem has no other way to them. Files of the program itself stay
 * out: one of those can hold what its author does not want in the output (`.env`).
 */
import * as path from "path";
import { memberName } from "../cjs-wrapper-names.js";
import { ts } from "../ts-api.js";
import { packageOfFile } from "./module-specifiers.js";

const isCallOf = (node: ts.Node, names: readonly string[], first: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  node.arguments[0] === first &&
  names.includes(ts.isIdentifier(node.expression) ? node.expression.text : (memberName(node.expression) ?? ""));

/** The constant path from the folder `dirname`, a use of `__dirname`, to a file that is read there. */
export function pathReadBeside(dirname: ts.Node): string | undefined {
  const joined = dirname.parent;
  if (!isCallOf(joined, ["join", "resolve"], dirname)) return undefined;
  if (!isCallOf(joined.parent, ["readFileSync", "readFile"], joined)) return undefined;
  const parts = joined.arguments.slice(1);
  return parts.length > 0 && parts.every(ts.isStringLiteralLike)
    ? path.posix.join(...parts.map(({ text }) => text))
    : undefined;
}

/** The file at `relative` from `file`, if both belong to one installed package. */
export function fileOfSamePackage(
  file: string,
  relative: string,
  canonicalize: (file: string) => string,
): string | undefined {
  const target = path.resolve(path.dirname(file), relative);
  const owner = packageOfFile(file);
  const root =
    owner && file.slice(0, file.lastIndexOf(path.join("node_modules", owner)) + "node_modules/".length + owner.length);
  return root && target.startsWith(root + path.sep) && canonicalize(target) === target ? target : undefined;
}

/** The name that the program has for the file at `relative` from the one it knows as `filename`. */
export const guestBeside = (filename: string, relative: string): string =>
  path.posix.resolve(path.posix.dirname(filename), relative.split(path.sep).join("/"));
