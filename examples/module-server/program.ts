/**
 * Follows the imports of a program by URL, from its entry file on, and names the program by its content. Runs in the
 * Worker, in the command that builds in advance and in a browser: it needs `fetch` or something like it, and no compiler.
 */
import { init, parse } from "es-module-lexer/js";

/** `imports` and `integrity` of an import map, in the file modules.json beside the entry. All parts are optional. */
export interface ModuleMap {
  /** What a bare name stands for, or with a slash at its end all names that begin with it. */
  imports?: Record<string, string>;
  /** `sha256-…` by URL. A file outside the entry's folder must be listed. */
  integrity?: Record<string, string>;
}

export interface Program {
  /** The entry's name in `files`. */
  entry: string;
  /** Sources by name. The names follow the URLs, and imports lead from name to name. */
  files: Record<string, string>;
}

export interface LoadedProgram extends Program {
  /** The hash of each file as it was fetched, by URL. */
  hashes: Map<string, string>;
}

export interface LoadOptions {
  /** The text at a URL, or undefined where there is none. */
  read: (url: URL) => Promise<string | undefined>;
  /** Takes every file as it is, to write the hashes down. */
  trustAll?: boolean;
}

const LARGEST_PROGRAM = 5_000_000;
const MOST_FILES = 1000;
const SOURCE = /\.(ts|js|mjs)$/;

export async function loadProgram(entry: URL, { read, trustAll = false }: LoadOptions): Promise<LoadedProgram> {
  await init;
  const mapUrl = new URL("modules.json", entry);
  const resolve = resolver(JSON.parse((await read(mapUrl)) ?? "{}"), mapUrl);
  const folder = new URL(".", entry).href;
  const belongsToApp = (url: URL) => url.href.startsWith(folder);
  const files: Record<string, string> = Object.create(null);
  const hashes = new Map<string, string>();
  let size = 0;

  const visit = async (url: URL): Promise<void> => {
    if (hashes.has(url.href)) return;
    hashes.set(url.href, "");
    if (hashes.size > MOST_FILES) throw new Error(`The program has more than ${MOST_FILES} files`);
    // The compiler takes a//b for a/b.
    if (url.pathname.includes("//")) throw new Error(`${url} has an empty folder name`);
    if (!SOURCE.test(url.pathname)) throw new Error(`${url} is not a .ts, .js or .mjs file`);
    const text = await read(url);
    if (text === undefined) throw new Error(`${url} was not found`);
    size += text.length;
    if (size > LARGEST_PROGRAM) throw new Error(`The program is larger than ${LARGEST_PROGRAM} characters`);

    const hash = await sha256(text);
    const expected = resolve.integrity.get(url.href);
    if (!trustAll && (expected ? expected !== hash : !belongsToApp(url))) {
      const reason = expected ? `does not have the hash ${expected}` : "has no hash in modules.json";
      throw new Error(`${url} ${reason}; it has ${hash}`);
    }
    hashes.set(url.href, hash);

    let source = "";
    let copied = 0;
    const found: URL[] = [];
    for (const { type, specifier, start, end } of parse(text)[0]) {
      if (type === "import-meta") continue;
      // What it loads would be known only when the program runs, and nothing could check it before.
      if (type !== "static" || specifier === undefined) throw new Error(`${url} uses import()`);
      const target = resolve.specifier(specifier, url);
      if (belongsToApp(target) && !belongsToApp(url)) throw new Error(`${url} imports a file of the app, ${target}`);
      // With the quotes around it.
      source += text.slice(copied, start - 1) + JSON.stringify(relativeName(nameOf(url), nameOf(target)));
      copied = end + 1;
      found.push(target);
    }
    files[nameOf(url)] = source + text.slice(copied);
    await Promise.all(found.map(visit));
  };
  await visit(entry);
  // They arrive in any order.
  const sorted = Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)));
  return { entry: nameOf(entry), files: sorted, hashes };
}

/** Names what a compiler makes of a program: the same sources and the same compiler give the same key. */
export function programKey({ entry, files }: Program, compiler: string): Promise<string> {
  return hexSha256(JSON.stringify([compiler, entry, Object.entries(files)]));
}

function resolver({ imports = {}, integrity = {} }: ModuleMap, base: URL) {
  // The longest name first, as in an import map.
  const prefixes = Object.keys(imports)
    .filter((name) => name.endsWith("/"))
    .sort((a, b) => b.length - a.length);
  return {
    integrity: new Map(Object.entries(integrity).map(([url, hash]) => [new URL(url, base).href, hash])),
    specifier(name: string, from: URL): URL {
      if (/^(\.{0,2}\/|https?:)/.test(name)) return new URL(name, from);
      if (Object.hasOwn(imports, name)) return new URL(imports[name]!, base);
      const prefix = prefixes.find((each) => name.startsWith(each));
      if (!prefix) throw new Error(`${from} imports ${name}, which modules.json does not name`);
      return new URL(name.slice(prefix.length), new URL(imports[prefix]!, base));
    },
  };
}

/** Different URLs never get one name. The query comes first because the name has to end like a source file. */
function nameOf({ protocol, host, search, pathname }: URL): string {
  return `${protocol.slice(0, -1)}/${encodeURIComponent(host)}/${encodeURIComponent(search) || "-"}${pathname}`;
}

const relativeName = (from: string, to: string): string => `${"../".repeat(from.split("/").length - 1)}${to}`;

const digest = async (data: string | Uint8Array): Promise<Uint8Array> =>
  new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      (typeof data === "string" ? new TextEncoder().encode(data) : data) as BufferSource,
    ),
  );

/** As in the `integrity` attribute of HTML. */
export async function sha256(data: string | Uint8Array): Promise<string> {
  return `sha256-${btoa(String.fromCharCode(...(await digest(data))))}`;
}

async function hexSha256(text: string): Promise<string> {
  return Array.from(await digest(text), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
