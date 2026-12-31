/**
 * Answers the requests. `GET /m/<URL of an entry file>` gives a JavaScript module with the exports of that program, and
 * `GET /wasm/<key>/<build>.wasm` the compiled program behind it. Knows nothing of Cloudflare: worker.ts connects it.
 */
import type { Build, Compiled } from "./compile.ts";
import { loadProgram, programKey, sha256, type LoadOptions, type Program } from "./program.ts";

/** What the server needs to know of a compiled program without reading it. */
export interface Description {
  integrity: string;
  /** The names of the functions that the program exports. */
  exports: string[];
}

/** Files by name. A build has two: the module, and its description, which is written last. */
export interface Store {
  get(name: string): Promise<Uint8Array | undefined>;
  put(name: string, content: Uint8Array): Promise<void>;
}

export interface ModuleServer {
  /** Names the compiler in use, so that a new one does not serve what an old one made. */
  compilerId: string;
  store: Store;
  /** Compiles and stores a program: `buildAndStore` where the compiler is. */
  build: (program: Program, key: string, build: Build) => Promise<Description>;
  /** Starts the optimized build and does not wait for it. */
  optimizeLater: (program: Program, key: string) => void;
  read: LoadOptions["read"];
  /** Sources may come from URLs that start with one of these. Without it, anyone could have anything compiled. */
  allowed: readonly string[];
}

export async function handle(request: Request, server: ModuleServer): Promise<Response> {
  const { pathname, search } = new URL(request.url);
  if (request.method !== "GET") return failure(405, "Only GET");
  const wasm = /^\/wasm\/([0-9a-f]{64}\/(?:quick|optimized)\.wasm)$/.exec(pathname);
  if (wasm) return compiledProgram(wasm[1]!, server.store);
  if (!pathname.startsWith("/m/")) return failure(404, "Ask for /m/<URL of an entry file>");
  try {
    // Some clients and proxies merge the two slashes of the inner URL.
    const entry = new URL(pathname.slice("/m/".length).replace(/^(https?:)\/+/, "$1//") + search);
    return await programModule(entry, server);
  } catch (error) {
    return failure(422, messageOf(error));
  }
}

async function programModule(entry: URL, server: ModuleServer): Promise<Response> {
  const { entry: name, files } = await loadProgram(entry, { read: readerWithin(server) });
  const program = { entry: name, files };
  const key = await programKey(program, server.compilerId);
  const optimized = await described(server.store, key, "optimized");
  if (optimized) return moduleResponse(moduleText(key, "optimized", optimized), "optimized", "store");
  // Every request asks until it is there, in case an earlier try was cut off.
  const optimize = () => server.optimizeLater(program, key);
  const quick = await described(server.store, key, "quick");
  if (quick) {
    optimize();
    return moduleResponse(moduleText(key, "quick", quick), "quick", "store");
  }
  const text = server.build(program, key, "quick").then((built) => {
    optimize();
    return moduleText(key, "quick", built);
  });
  const inTime = await Promise.race([text, new Promise<void>((resolve) => setTimeout(resolve, PATIENCE_MS))]);
  return moduleResponse(inTime ?? textWithSignsOfLife(text), "quick", "compiler");
}

/** A browser gives up on an answer that does not begin. */
const PATIENCE_MS = 20_000;

/** Empty lines while a large program compiles, then the module, or one that throws the compiler's message. */
function textWithSignsOfLife(text: Promise<string>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setInterval>;
  return new ReadableStream({
    async start(controller) {
      controller.enqueue(encoder.encode("\n"));
      timer = setInterval(() => controller.enqueue(encoder.encode("\n")), PATIENCE_MS);
      const ending = await text.catch((error) => `throw new Error(${JSON.stringify(messageOf(error))});\n`);
      clearInterval(timer);
      controller.enqueue(encoder.encode(ending));
      controller.close();
    },
    cancel: () => clearInterval(timer),
  });
}

function moduleResponse(body: BodyInit, build: Build, source: "store" | "compiler"): Response {
  return new Response(body, {
    headers: {
      ...HEADERS,
      "content-type": "text/javascript; charset=utf-8",
      // The sources behind the URL can change at any time, and a quick build is soon replaced.
      "cache-control": build === "optimized" ? "public, max-age=60" : "no-store",
      "x-js2-build": build,
      "x-js2-from": source,
    },
  });
}

function readerWithin({ allowed, read }: ModuleServer): LoadOptions["read"] {
  return (url) => {
    if (!allowed.some((start) => url.href.startsWith(start))) throw new Error(`${url} is not from an allowed place`);
    return read(url);
  };
}

export async function buildAndStore(
  compile: (program: Program, build: Build) => Promise<Compiled>,
  store: Store,
  program: Program,
  key: string,
  build: Build,
): Promise<Description> {
  const { binary, exports } = await compile(program, build);
  const description = { integrity: await sha256(binary), exports };
  await store.put(`${key}/${build}.wasm`, binary);
  await store.put(`${key}/${build}.json`, new TextEncoder().encode(JSON.stringify(description)));
  return description;
}

async function described(store: Store, key: string, build: Build): Promise<Description | undefined> {
  const file = await store.get(`${key}/${build}.json`);
  return file && JSON.parse(new TextDecoder().decode(file));
}

/** What the browser gets for the entry's URL. Its imports are relative to this server. */
function moduleText(key: string, build: Build, { integrity, exports }: Description): string {
  const names = exports.map((exported, i) => `f${i} as ${JSON.stringify(exported)}`);
  return `import { start } from "/host.js";
const program = await start(new URL("/wasm/${key}/${build}.wasm", import.meta.url).href, ${JSON.stringify(integrity)});
${exports.map((exported, i) => `const f${i} = program[${JSON.stringify(exported)}];\n`).join("")}export { ${names.join(", ")} };
`;
}

/** Any page may load a program: it is made of sources that the page could read itself. */
const HEADERS = { "access-control-allow-origin": "*", "x-content-type-options": "nosniff" };

async function compiledProgram(name: string, store: Store): Promise<Response> {
  const binary = await store.get(name);
  if (!binary) return failure(404, "This program was not compiled here");
  return new Response(binary as BodyInit, {
    headers: {
      ...HEADERS,
      "content-type": "application/wasm",
      "cache-control": "public, max-age=31536000, immutable",
    },
  });
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const failure = (status: number, message: string): Response =>
  new Response(`${message}\n`, {
    status,
    headers: { ...HEADERS, "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
