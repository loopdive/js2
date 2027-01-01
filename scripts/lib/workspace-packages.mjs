// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// scripts/lib/workspace-packages.mjs — the packages of this repository (#10820): one definition of which folder is
// which package and where its modules are, for the tools that do not resolve imports through Node.

import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join, posix, relative, sep } from "node:path";

const PACKAGES = "packages";

/**
 * Where the packages are named: one link per package, which is what lets a file below `packages/` import a package
 * by its name. The links are in the repository, so every checkout resolves a name to its own files; a link in the
 * root's `node_modules` would not, because worktrees share that folder.
 */
export const PACKAGE_LINKS = `${PACKAGES}/node_modules`;

/**
 * What a change to the compiler touches, as paths for git: the sources, and the manifests and links of the packages.
 * The folder also holds the published proxy (`packages/js2wasm/`), so a reader that must not count it filters by
 * `isInSources`.
 */
export const COMPILER_PATHS = ["src", PACKAGES];

/** The names that have a link, a scoped one as `@scope/name`. A root without the folder has no packages. */
function linkedNames(repoRoot) {
  const links = join(repoRoot, PACKAGE_LINKS);
  if (!existsSync(links)) return [];
  return readdirSync(links)
    .flatMap((entry) =>
      entry.startsWith("@") ? readdirSync(join(links, entry)).map((name) => `${entry}/${name}`) : [entry],
    )
    .sort();
}

/** Whether a path is in a folder of the compiler's code: `src/`, or the `src/` of a package. */
export const isInSources = (path) => /^(src|packages\/[^/]+\/src)\//.test(path);

/**
 * Where the modules of a package are, read from its `exports`: every entry maps `./x.js` onto `./<modules>/x.ts`.
 * A package has one such folder, so that a module's name says where its file is, and the folder is one that the
 * gates count as the compiler's code.
 */
function modulesOf(folder, manifest) {
  const folders = Object.entries(manifest.exports).map(([key, target]) => {
    const written = key.slice(2).replace(/\.js$/, ".ts");
    if (!target.endsWith(written)) throw new Error(`${manifest.name}: export ${key} does not name ${target}`);
    return target.slice(2, target.length - written.length);
  });
  if (new Set(folders).size !== 1) throw new Error(`${manifest.name}: its exports name more than one folder`);
  const modules = posix.join(folder, folders[0]).replace(/\/$/, "");
  if (!isInSources(`${modules}/`)) throw new Error(`${manifest.name}: its modules are not in a src/ folder`);
  return modules;
}

/**
 * The packages of this repository, paths relative to it with `/`.
 *
 * @returns {{ name: string, folder: string, modules: string, exports: string[], dependencies: string[] }[]}
 */
export function workspacePackages(repoRoot) {
  const root = realpathSync(repoRoot);
  return linkedNames(repoRoot).map((name) => {
    const folder = relative(root, realpathSync(join(repoRoot, PACKAGE_LINKS, name)))
      .split(sep)
      .join("/");
    const manifest = JSON.parse(readFileSync(join(repoRoot, folder, "package.json"), "utf8"));
    if (manifest.name !== name) throw new Error(`${PACKAGE_LINKS}/${name} leads to the package ${manifest.name}`);
    return {
      name,
      folder,
      modules: modulesOf(folder, manifest),
      exports: Object.keys(manifest.exports),
      dependencies: Object.keys(manifest.dependencies ?? {}),
    };
  });
}

/** The folders of the compiler's code, `src` also where it is no package: in the root that a test builds. */
export const sourceFolders = (repoRoot) => [
  ...new Set(["src", ...workspacePackages(repoRoot).map(({ modules }) => modules)]),
];

/**
 * Whether a file can import a package by its name: Node, TypeScript and the bundlers look for a name in the
 * `node_modules` folders above the importing file, and the links are above the packages only. What is still in `src/`
 * and every test or script imports a package's file by its path.
 */
export const canNamePackages = (path) => path.startsWith(`${PACKAGES}/`);

/** The package that holds a file, or undefined for a file outside every package, such as a test. */
export const packageOf = (packages, path) => packages.find(({ folder }) => path.startsWith(`${folder}/`));

/** The path that a module's name stands for, as written with `.js`, where the name begins with a package's name. */
export function pathOfModule(packages, specifier) {
  const pack = packages.find(({ name }) => specifier.startsWith(`${name}/`));
  return pack && posix.join(pack.modules, specifier.slice(pack.name.length + 1));
}

/** The file that such a name stands for. */
export const fileOfModule = (packages, specifier) => pathOfModule(packages, specifier)?.replace(/\.js$/, ".ts");

/** Whether a package lets others import one of its modules, given as a path relative to its modules. */
export function exportsModule(pack, module) {
  const key = `./${module}`;
  return pack.exports.some((entry) => {
    const [before, after] = entry.split("*");
    return after === undefined
      ? entry === key
      : key.startsWith(before) && key.endsWith(after) && key.length >= entry.length - 1;
  });
}
