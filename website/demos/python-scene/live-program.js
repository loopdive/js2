// Keeps a scene running while its text changes: compiles the newest text, starts it beside the running version, hands
// over where the things are and how they move, and only then lets go of the old one.
import CompileWorker from "./compile-worker.js?worker";
import RunWorker from "./run-worker.js?worker";

/** A program that takes longer for one answer is taken for one that never ends. */
const PATIENCE = 3000;

/** A worker that is asked questions. */
class Helper {
  #answers = new Map();
  #count = 0;

  constructor(worker) {
    this.worker = worker;
    worker.addEventListener("message", ({ data: { id, answer } }) => {
      this.#answers.get(id)?.resolve(answer);
      this.#answers.delete(id);
    });
    worker.addEventListener("error", ({ message }) => this.#fail(message || "A part of the page did not load."));
  }

  ask(question, { transfer = [], patience } = {}) {
    const id = ++this.#count;
    const answer = new Promise((resolve, reject) => this.#answers.set(id, { resolve, reject }));
    this.worker.postMessage({ id, question }, transfer);
    if (!patience) return answer;
    const timer = setTimeout(() => {
      this.#fail(`The program gave no answer for ${patience / 1000} seconds, so the page has stopped it.`);
      this.stop();
    }, patience);
    return answer.finally(() => clearTimeout(timer));
  }

  /** Whoever still waits for an answer gets undefined. */
  stop() {
    this.worker.terminate();
    for (const { resolve } of this.#answers.values()) resolve(undefined);
    this.#answers.clear();
  }

  #fail(message) {
    for (const { reject } of this.#answers.values()) reject(new Error(message));
    this.#answers.clear();
  }
}

const newRunner = () => new Helper(new RunWorker());

export class LiveProgram {
  #compiler = new Helper(new CompileWorker());
  /** Started ahead, because a worker takes a moment to load. */
  #spare = newRunner();
  #running;
  /** After an error of its own the program stands still, and the next version goes on from there. */
  #isHalted = false;
  #wanted;
  #isBusy = false;

  /** `onSwap` gets the new version and its times; `onError` the error of a text, `{ message, line }`. */
  constructor({ onSwap, onError }) {
    this.onSwap = onSwap;
    this.onError = onError;
  }

  /** Runs `source` as soon as it is compiled. `isFresh`: the things start at their first places. */
  async show(source, { isFresh = false } = {}) {
    this.#wanted = { source, isFresh: isFresh || this.#wanted?.isFresh === true, asked: performance.now() };
    if (this.#isBusy) return;
    this.#isBusy = true;
    while (this.#wanted) {
      const wanted = this.#wanted;
      this.#wanted = undefined;
      try {
        await this.#replace(wanted);
      } catch ({ message }) {
        this.onError({ message });
      }
    }
    this.#isBusy = false;
  }

  /** The things of the next frame, or undefined if there is no program or its answer came too late. */
  async frame(moment, buffer) {
    const runner = this.#running;
    if (!runner || this.#isHalted) return undefined;
    let answer;
    try {
      answer = await runner.ask({ frame: { ...moment, buffer } }, { transfer: [buffer], patience: PATIENCE });
    } catch ({ message }) {
      if (runner !== this.#running) return undefined;
      // Nothing is left that a new version could go on from.
      this.#running = undefined;
      return { error: message };
    }
    if (runner !== this.#running) return undefined;
    this.#isHalted = answer.error !== undefined;
    return answer;
  }

  async #replace({ source, isFresh, asked }) {
    const { error, module, kept, time: compileTime } = await this.#compiler.ask(source);
    if (error) return this.onError(error);
    const state = isFresh ? undefined : await this.#running?.ask({ keep: {} }, { patience: PATIENCE });
    const size = module.byteLength;
    const runner = this.#spare;
    this.#spare = newRunner();
    const started = await runner.ask({ start: { module, kept, state } }, { patience: PATIENCE });
    if (started.error) {
      runner.stop();
      return this.onError({ message: started.error });
    }
    this.#running?.stop();
    this.#running = runner;
    this.#isHalted = false;
    this.onSwap({ ...started, asked, compileTime, size });
  }
}
