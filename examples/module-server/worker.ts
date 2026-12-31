/** Connects the handler to Cloudflare: an R2 bucket for what was compiled, and a container that compiles. */
import { DurableObject } from "cloudflare:workers";
import type { Build } from "./compile.ts";
import { compileRemotely } from "./compiler-client.ts";
import { buildAndStore, handle, type Description, type Store } from "./handler.ts";
import compiler from "./out/compiler.json";
import type { Program } from "./program.ts";

interface Env {
  STORE: R2Bucket;
  ASSETS: Fetcher;
  COMPILER: DurableObjectNamespace<Compiler>;
  /** URL starts, separated by spaces. */
  ALLOWED_SOURCES: string;
  /** Where server.ts already runs. For trying the Worker on a computer without Docker. */
  COMPILER_URL?: string;
}

const PORT = 8080;
const IDLE_MS = 60 * 1000;
/** Until then a failed build is not tried again, however many visitors ask. */
const RETRY_MS = 60 * 1000;

/** About 1 MB of source needs 6 GB, five small files need well under one. */
const LARGE_PROGRAM = 200_000;

const bucketStore = (bucket: R2Bucket): Store => ({
  async get(name) {
    const object = await bucket.get(name);
    return object ? new Uint8Array(await object.arrayBuffer()) : undefined;
  },
  async put(name, content) {
    await bucket.put(name, content);
  },
});

/**
 * Builds one program, in a container of its own: a source that breaks into the compiler can spoil only its own result.
 * However many visitors ask, each build runs once.
 */
export class Compiler extends DurableObject<Env> {
  #running = new Map<Build, Promise<Description>>();

  build(program: Program, key: string, build: Build): Promise<Description> {
    let running = this.#running.get(build);
    if (!running) {
      const send = this.#senderFor(program);
      const compile = () => compileRemotely(send, program, key, build);
      const forget = () => this.#running.delete(build);
      running = buildAndStore(compile, bucketStore(this.env.STORE), program, key, build);
      running.then(forget, () => setTimeout(forget, RETRY_MS));
      this.#running.set(build, running);
    }
    return running;
  }

  /**
   * Answers at once. A Worker's own work ends 30 seconds after its response, too soon for a large program. This object
   * stays in memory as long as it asks the container for the result.
   */
  optimizeLater(program: Program, key: string): void {
    this.build(program, key, "optimized").catch((error) => console.error(key, error));
  }

  #senderFor({ files }: Program): (path: string, init?: RequestInit) => Promise<Response> {
    const { COMPILER_URL } = this.env;
    if (COMPILER_URL) return (path, init) => fetch(COMPILER_URL + path, init);
    const size = Object.values(files).reduce((sum, text) => sum + text.length, 0);
    const instance = size > LARGE_PROGRAM ? "standard-4" : ("standard-2" as const);
    return async (path, init) => {
      const port = await this.#runningContainer(instance);
      return port.fetch(`http://compiler${path}`, init);
    };
  }

  async #runningContainer(instance: "standard-2" | "standard-4"): Promise<Fetcher> {
    const container = this.ctx.container!;
    const port = container.getTcpPort(PORT);
    if (container.running) return port;
    container.start({
      image: container.images.base,
      instance,
      // Without a network, a source that breaks into the compiler reaches nothing and tells nobody.
      enableInternet: false,
      env: { PORT: String(PORT) },
    });
    await container.setInactivityTimeout(IDLE_MS);
    for (let tries = 0; ; tries++) {
      try {
        await port.fetch("http://compiler/");
        return port;
      } catch (error) {
        if (tries === 100) throw error;
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }
  }
}

export default {
  async fetch(request, env, ctx) {
    const { origin } = new URL(request.url);
    return handle(request, {
      compilerId: compiler.id,
      store: bucketStore(env.STORE),
      build: (program, key, build) => env.COMPILER.getByName(key).build(program, key, build),
      optimizeLater: (program, key) => ctx.waitUntil(env.COMPILER.getByName(key).optimizeLater(program, key)),
      allowed: [`${origin}/`, ...env.ALLOWED_SOURCES.split(" ").filter(Boolean)],
      async read(url) {
        // A redirect of another server could lead out of the allowed places. The own files redirect from @ to %40.
        const response = await (url.origin === origin ? env.ASSETS.fetch(url) : fetch(url, { redirect: "manual" }));
        return response.ok ? response.text() : undefined;
      },
    });
  },
} satisfies ExportedHandler<Env>;
