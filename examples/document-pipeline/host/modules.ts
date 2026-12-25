// Calls modules in a thread of their own, with a time limit. Knows no platform: how to start a thread is handed in.
import type { Message, Reply } from "./pipeline.ts";

export interface Call {
  /** Where the thread finds the module's bytes: a path in Node, a URL in the browser. */
  file: string;
  message: Message;
}
export interface Answer {
  /** The module's reply as JSON, because only data may leave: it can be an object with getters or functions. */
  reply?: string;
  error?: string;
}
export interface Thread {
  ask(call: Call): Promise<Answer>;
  stop(): void;
}

export class ModuleRunner {
  private thread?: Thread;
  // One call after the other: the thread answers in the order of the questions, and a stopped one takes all with it.
  private last: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly start: () => Thread,
    private readonly directory: string,
    private readonly timeLimit = 1000,
  ) {}

  call(module: string, message: Message): Promise<Reply> {
    const reply = this.last.then(() => this.callNow(module, message));
    this.last = reply.catch(() => {});
    return reply;
  }

  private async callNow(module: string, message: Message): Promise<Reply> {
    this.thread ??= this.start();
    let timer: ReturnType<typeof setTimeout>;
    const timeUp = new Promise<Answer>((resolve) => {
      timer = setTimeout(() => {
        this.close();
        resolve({ error: `did not come back within ${this.timeLimit} ms` });
      }, this.timeLimit);
    });
    const { reply, error } = await Promise.race([
      this.thread.ask({ file: `${this.directory}/${module}.wasm`, message }),
      timeUp,
    ]).finally(() => clearTimeout(timer));
    if (reply === undefined) throw new Error(`"${module}": ${error}`);
    return JSON.parse(reply);
  }

  close(): void {
    this.thread?.stop();
    this.thread = undefined;
  }
}
