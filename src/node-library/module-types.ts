// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The types of Node's modules, by module: JSDoc that declares `Module` and the types a program can import. A module
 * without a row is `any`.
 */
const PATH = `/**
 * @typedef {{ root: string, dir: string, base: string, ext: string, name: string }} ParsedPath
 * @typedef {Partial<ParsedPath>} FormatInputPathObject
 * @typedef {{
 *   resolve(...paths: string[]): string,
 *   normalize(path: string): string,
 *   isAbsolute(path: string): boolean,
 *   join(...paths: string[]): string,
 *   relative(from: string, to: string): string,
 *   toNamespacedPath(path: string): string,
 *   dirname(path: string): string,
 *   basename(path: string, suffix?: string): string,
 *   extname(path: string): string,
 *   format(path: FormatInputPathObject): string,
 *   parse(path: string): ParsedPath,
 *   matchesGlob(path: string, pattern: string): boolean,
 *   sep: "/" | "\\\\",
 *   delimiter: ":" | ";",
 *   win32: Module,
 *   posix: Module,
 *   _makeLong(path: string): string,
 * }} Module
 * @typedef {Module} PlatformPath
 */`;

export const MODULE_TYPES: Readonly<Record<string, string>> = { path: PATH, "path/posix": PATH, "path/win32": PATH };
