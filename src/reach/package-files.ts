// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9859) The files that a build takes from each npm package, as they stand on the disk, and what each of them loads. */
import { getDefaultEnvironment } from "../env.js";
import type { ResolvedProject } from "../project-resolution.js";
import { APP, packageOf } from "../isolate/packages.js";
import { MADE_FOR } from "../node/commonjs/cjs-loader-graph.js";

export interface PackageFile {
  /** Its path in the package. */
  readonly name: string;
  readonly text: string;
  /** What the build has for the name of a module: a file of the same package, or another package. */
  target(specifier: string): { readonly file: string } | { readonly package: string } | undefined;
}

export interface PackageFiles {
  /** Where it is installed, without the first `node_modules/`: `a`, or `a/node_modules/b` for a copy that only `a` has. */
  readonly name: string;
  /** More than one where the build has several. */
  readonly version: string;
  /** By path: two versions of a package have files of the same names. */
  readonly files: ReadonlyMap<string, PackageFile>;
  /** The files that code outside the package loads. */
  readonly entries: ReadonlySet<string>;
  /** The `imports` of `package.json`, which say what a name such as `#x` loads. */
  readonly aliases: ReadonlySet<string>;
}

interface Location {
  readonly package: string;
  /** The folder of the package, or the file that is one by itself. */
  readonly folder: string;
  readonly path: string;
}

/** pnpm, Bun and Deno keep each version in a folder of its own, whose name an update changes. */
const STORE = /^.*\/node_modules\/\.[^/]+\/[^/]+\/(?=node_modules\/)/;
/** Yarn does too, and names no package there. */
const YARN_STORE = /^.*\/node_modules\/\.store\/[^/]+\/package(?=\/)/;

/** Undefined for a file of the program itself. */
export function locationOf(file: string): Location | undefined {
  const path = file.replaceAll("\\", "/");
  const [stored] = YARN_STORE.exec(path) ?? [];
  const folder = stored ?? packageOf(path);
  if (folder === APP) return undefined;
  const name = stored === undefined ? undefined : manifestOf(folder).name;
  const installed = folder.replace(STORE, "").replace(/^.*?(?<=^|\/)node_modules\//, "");
  return { package: typeof name === "string" ? name : installed, folder, path };
}

const read = (path: string): string | undefined => {
  try {
    return getDefaultEnvironment().fs!.readFileSync(path, "utf-8");
  } catch {
    return undefined;
  }
};

interface Manifest {
  readonly name?: unknown;
  readonly version?: unknown;
  readonly imports?: unknown;
}

/** What `package.json` says; nothing where there is none, or where it is broken. */
function manifestOf(folder: string): Manifest {
  try {
    const text = read(`${folder}/package.json`) ?? "{}";
    return (JSON.parse(text.replace(/^\uFEFF/, "")) as Manifest | null) ?? {};
  } catch {
    return {};
  }
}

const newPackage = () => ({
  versions: new Set<string>(),
  files: new Map<string, PackageFile>(),
  entries: new Set<string>(),
  aliases: new Set<string>(),
});

/** The packages of the project, in the order of their names. */
export function packageFiles({ fileKeys, program }: ResolvedProject): PackageFiles[] {
  const pathOf = new Map([...fileKeys].map(([path, key]) => [key, path]));
  const edges = program.resolutions as Readonly<Record<string, Readonly<Record<string, string>> | undefined>>;
  /** The file on the disk behind a module that the build made for it. */
  const original = (key: string): string => {
    const made = edges[key]?.[MADE_FOR];
    return made === undefined ? key : original(made);
  };
  const packages = new Map<string, ReturnType<typeof newPackage>>();
  const packageAt = (name: string) => {
    if (!packages.has(name)) packages.set(name, newPackage());
    return packages.get(name)!;
  };
  const located = (key: string): Location | undefined => locationOf(pathOf.get(key) ?? key);

  for (const key of Object.keys(program.files)) {
    const from = located(key);
    for (const target of Object.values(edges[key] ?? {}).map(original)) {
      const to = located(target);
      if (to && to.folder !== from?.folder) packageAt(to.package).entries.add(to.path);
    }
    const text = original(key) === key && from ? read(pathOf.get(key)!) : undefined;
    if (!from || text === undefined) continue;
    const { versions, files, aliases } = packageAt(from.package);
    const { version, imports } = manifestOf(from.folder);
    versions.add(typeof version === "string" ? version : "unknown");
    if (imports !== undefined) aliases.add(JSON.stringify(imports));
    const target: PackageFile["target"] = (specifier) => {
      const found = edges[key]?.[specifier];
      if (found === undefined) return undefined;
      const to = located(original(found));
      if (to && to.folder === from.folder) return { file: to.path };
      return { package: to?.package ?? "the program itself" };
    };
    files.set(from.path, { name: from.path.slice(from.folder.length + 1) || from.package, text, target });
  }
  return [...packages]
    .filter(([, { files }]) => files.size > 0)
    .map(([name, { versions, files, entries, aliases }]) => ({
      name,
      version: [...versions].sort().join(", "),
      files,
      entries,
      aliases,
    }))
    .sort((a, b) => (a.name < b.name ? -1 : 1));
}
