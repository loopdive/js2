// Keeps a scene running while its text changes: compiles the newest text, starts it beside the running version, hands
// over where the things are and how they move, and only then lets go of the old one.
import CompileWorker from "./compile-worker.js?worker";
import { Helper, ScenePlayer } from "./scene-player.js";

export class LiveProgram extends ScenePlayer {
  #compiler = new Helper(new CompileWorker());
  #wanted;
  #isBusy = false;

  /** `onSwap` gets the new version and its times; `onError` the error of a text, `{ message, line }`. */
  constructor({ onSwap, onError }) {
    super();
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

  async #replace({ source, isFresh, asked }) {
    const { error, module, kept, time: compileTime } = await this.#compiler.ask(source);
    if (error) return this.onError(error);
    const started = await this.replace({ module, kept }, { isFresh });
    if (started) this.onSwap({ ...started, asked, compileTime, size: module.byteLength });
  }
}
