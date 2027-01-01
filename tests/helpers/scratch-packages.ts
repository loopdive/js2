// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

interface ScratchManifest {
  readonly name: string;
  readonly exports: Record<string, string>;
  readonly dependencies?: readonly string[];
}

/** Writers for a scratch root that is laid out as this repository is: files, and packages with their links (#10820). */
export function scratchPackages(root: string) {
  const file = (path: string, text: string): void => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const manifest = (folder: string, { name, exports, dependencies = [] }: ScratchManifest): void =>
    file(
      `${folder}/package.json`,
      JSON.stringify({
        name,
        exports,
        dependencies: Object.fromEntries(dependencies.map((each) => [each, "workspace:*"])),
      }),
    );
  /** A package as `scripts/lib/workspace-packages.mjs` reads it: its manifest and the link that names it. */
  const packageAt = (folder: string, described: ScratchManifest): void => {
    manifest(folder, described);
    const link = join(root, "packages/node_modules", described.name);
    mkdirSync(dirname(link), { recursive: true });
    symlinkSync(join(root, folder), link);
  };
  return { file, manifest, packageAt };
}
