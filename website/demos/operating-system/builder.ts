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

export interface Built extends BuildAnswer {
  /** From the request to the answer, in milliseconds. */
  readonly time: number;
}

export class Builder {
  private readonly quick = new Compiler();
  private readonly thorough = new Compiler();
  /** The optimized programs of this visit, by digest. */
  private readonly joined = new Map<string, Promise<Built>>();
  private readonly finished = new Map<string, Built>();

  /** The program as it can start soonest: optimized if it already is, else its files linked. */
  async soon(files: Files, root: string): Promise<Built> {
    const started = performance.now();
    const linked = await this.quick.build({ files, root, form: "linked" });
    return this.finished.get(linked.digest) ?? { ...linked, time: performance.now() - started };
  }

  /** The program that `soon` answered, optimized as one module. */
  optimized(files: Files, root: string, digest: string): Promise<Built> {
    let build = this.joined.get(digest);
    if (!build) {
      const started = performance.now();
      build = this.thorough.build({ files, root, form: "joined" }).then((answer) => {
        const built: Built = { ...answer, time: performance.now() - started };
        this.finished.set(digest, built);
        return built;
      });
      this.joined.set(digest, build);
    }
    return build;
  }

  /** The optimized program with its bytes. */
  async shipped(files: Files, root: string): Promise<BuildAnswer & { readonly bytes: Uint8Array }> {
    const answer = await this.thorough.build({ files, root, form: "joined", withBytes: true });
    return answer as BuildAnswer & { readonly bytes: Uint8Array };
  }
}
