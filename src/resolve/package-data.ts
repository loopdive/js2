// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10926) Text files that an installed package reads beside its own code: jsdom its style sheet, with
 * `fs.readFileSync(path.resolve(__dirname, "../default-stylesheet.css"))`. They are as much a part of the package as
 * the modules it loads. A program with a private filesystem has no other way to them. Files of the program itself and
 * hidden ones stay out: one of those can hold what its author does not want in the output (`.env`).
 */
import { readFileSync } from "fs";
import * as path from "path";
import { memberName } from "../cjs-wrapper-names.js";
import { ts } from "../ts-api.js";
import { installation } from "./dependency-filenames.js";

const isCallOf = (node: ts.Node, names: readonly string[], first: ts.Node): node is ts.CallExpression =>
  ts.isCallExpression(node) &&
  node.arguments[0] === first &&
  names.includes(ts.isIdentifier(node.expression) ? node.expression.text : (memberName(node.expression) ?? ""));

/** The constant path from the folder `dirname`, a use of `__dirname`, to a file that is read there. */
export function pathReadBeside(dirname: ts.Node): string | undefined {
  const joined = dirname.parent;
  const isJoin = isCallOf(joined, ["join"], dirname);
  if (!isJoin && !isCallOf(joined, ["resolve"], dirname)) return undefined;
  if (!isCallOf(joined.parent, ["readFileSync", "readFile"], joined)) return undefined;
  const parts = joined.arguments.slice(1);
  if (!parts.length || !parts.every(ts.isStringLiteralLike)) return undefined;
  // `join` takes a leading slash for a separator, `resolve` leaves the folder there.
  const texts = parts.map(({ text }) => text);
  return isJoin || !texts.some(path.posix.isAbsolute) ? path.posix.join(".", ...texts) : undefined;
}

/** The name that the program, which knows `file` as `filename`, has for `target` if both are of one installed package. */
export function nameBeside(
  filename: string,
  file: string,
  target: string,
  canonicalize: (file: string) => string,
): string | undefined {
  const root = installation(file)?.root;
  if (root === undefined || installation(target)?.root !== root || canonicalize(target) !== target) return undefined;
  const relative = path.relative(path.dirname(file), target).split(path.sep).join("/");
  return path.posix.resolve(path.posix.dirname(filename), relative);
}

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** The text of `file`, undefined where it is none (private files hold text) or hidden (`.env`, `.npmrc`). */
export function packageText(file: string): string | undefined {
  if (path.basename(file).startsWith(".")) return undefined;
  try {
    return UTF8.decode(readFileSync(file));
  } catch {
    return undefined;
  }
}
