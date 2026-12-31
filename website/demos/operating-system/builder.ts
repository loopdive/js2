// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) The page's side of the two compilers: one makes programs start soon, the other makes them fast meanwhile. */
import type { BuildAnswer, BuildRequest } from "./compile-worker.js";
import type { Files } from "./linker.js";

type Answer = { readonly id: number } & ({ readonly answer: BuildAnswer } | { readonly error: string });

class Compiler {
  private readonly worker = new Worker(new URL("./compile-worker.ts", import.meta.url), { type: "module" });
  private readonly waiting = new Map<number, (answer: Answer) => void>();
  private count = 0;
  private readonly broken: Promise<never>;

  constructor() {
    this.worker.addEventListener("message", ({ data }: MessageEvent<Answer>) => {
      this.waiting.get(data.id)?.(data);
      this.waiting.delete(data.id);
    });
    this.broken = new Promise((_, reject) =>
      this.worker.addEventListener("error", ({ message }) =>
        reject(new Error(message || "The compiler did not start. It needs a browser with WebAssembly GC.")),
      ),
    );
    this.broken.catch(() => {});
  }

  async build(request: Omit<BuildRequest, "id">): Promise<BuildAnswer> {
    const id = this.count++;
    const answered = new Promise<Answer>((resolve) => this.waiting.set(id, resolve));
    this.worker.postMessage({ id, ...request } satisfies BuildRequest);
    const answer = await Promise.race([answered, this.broken]);
    if ("error" in answer) throw new Error(answer.error);
    return answer.answer;
  }
}

export class Builder {
  private readonly quick = new Compiler();
  private readonly thorough = new Compiler();
  /** The optimized programs of this visit, and those that are being made, by digest. */
  private readonly joined = new Map<string, Promise<BuildAnswer | undefined>>();
  private readonly finished = new Map<string, BuildAnswer>();
  /** The digest that was last wanted of each program. */
  private readonly newest = new Map<string, string>();
  /** When the thorough compiler has done what it was asked so far. */
  private free: Promise<unknown> = Promise.resolve();

  /** The program as it can start soonest: optimized if it already is, else its files linked. */
  async soon(files: Files, root: string): Promise<BuildAnswer> {
    const linked = await this.quick.build({ files, root, form: "linked" });
    return this.finished.get(linked.digest) ?? linked;
  }

  /** The program that `soon` answered, optimized as one module. Nothing, if a newer version was wanted before its turn. */
  optimized(files: Files, root: string, digest: string): Promise<BuildAnswer | undefined> {
    this.newest.set(root, digest);
    const known = this.joined.get(digest);
    if (known) return known;
    const build = this.free.then(async () => {
      try {
        if (this.newest.get(root) !== digest) return undefined;
        const answer = await this.thorough.build({ files, root, form: "joined" });
        this.finished.set(digest, answer);
        return answer;
      } finally {
        if (!this.finished.has(digest)) this.joined.delete(digest);
      }
    });
    this.free = build.catch(() => {});
    this.joined.set(digest, build);
    return build;
  }

  /** The optimized program with its bytes. */
  async shipped(files: Files, root: string): Promise<BuildAnswer & { readonly bytes: Uint8Array }> {
    const answer = await this.thorough.build({ files, root, form: "joined", withBytes: true });
    return answer as BuildAnswer & { readonly bytes: Uint8Array };
  }
}
