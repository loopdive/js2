/**
 * Compiles in advance what the Worker would compile on the first request, for example on a GitHub runner:
 *
 *   node out/build.mjs --site site --url https://modules.example --out built app/app.ts
 *
 * reads the sources of `--url` in the folder `--site`, others from the network, and writes files that go into the
 * Worker's bucket. With `--lock` it writes the hashes of all files outside the entry's folder into modules.json.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { compileProgram } from "./compile.ts";
import { buildAndStore, type Store } from "./handler.ts";
import { loadProgram, programKey, type LoadOptions } from "./program.ts";

export const readerOf =
  (site: string, base: URL): LoadOptions["read"] =>
  async (url) => {
    if (url.origin !== base.origin) {
      const response = await fetch(url, { redirect: "error" });
      return response.ok ? response.text() : undefined;
    }
    try {
      return readFileSync(join(site, decodeURIComponent(url.pathname)), "utf8");
    } catch {
      return undefined;
    }
  };

/** Takes whatever the URLs give now, once, and holds the program to it from then on. */
export async function lock(site: string, entry: URL): Promise<void> {
  const file = join(site, new URL("modules.json", entry).pathname);
  const map = JSON.parse(readFileSync(file, "utf8"));
  const { hashes } = await loadProgram(entry, { read: readerOf(site, entry), trustAll: true });
  const folder = new URL(".", entry).href;
  const outside = [...hashes].filter(([url]) => !url.startsWith(folder)).sort(([a], [b]) => (a < b ? -1 : 1));
  // A path without the origin holds on every address that the site is served from.
  const integrity = Object.fromEntries(outside.map(([url, hash]) => [url.replace(`${entry.origin}/`, "/"), hash]));
  writeFileSync(file, `${JSON.stringify({ ...map, integrity }, null, 2)}\n`);
}

export const folderStore = (folder: string): Store => ({
  async get(name) {
    const file = join(folder, name);
    return existsSync(file) ? readFileSync(file) : undefined;
  },
  async put(name, content) {
    const file = join(folder, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  },
});

async function main(): Promise<void> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      site: { type: "string", default: "site" },
      url: { type: "string", default: "https://modules.example" },
      out: { type: "string", default: "built" },
      lock: { type: "boolean", default: false },
    },
  });
  const base = new URL(values.url);
  const { id } = JSON.parse(readFileSync(join(import.meta.dirname, "compiler.json"), "utf8"));
  for (const path of positionals) {
    const entry = new URL(path, base);
    if (values.lock) {
      await lock(values.site, entry);
      continue;
    }
    const program = await loadProgram(entry, { read: readerOf(values.site, base) });
    const key = await programKey(program, id);
    await buildAndStore(compileProgram, folderStore(values.out), program, key, "optimized");
    console.log(`${entry} -> ${key}`);
  }
}

// The tests import this file.
if (process.argv[1] === import.meta.filename) await main();
