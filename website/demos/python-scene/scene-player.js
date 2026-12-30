// The demo and the playground run the same scene modules. A stalled program can only block its own worker.
import RunWorker from "./run-worker.js?worker";

/** A program that takes longer for one answer is taken for one that never ends. */
const PATIENCE = 3000;

/** A worker that is asked questions. */
export class Helper {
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

export class ScenePlayer {
  #starting;
  #stopped = false;
  #texts = new Map();
  #look;
  /** Started ahead, because a worker takes a moment to load. */
  #spare = newRunner();
  #running;
  /** After an error of its own the program stands still, and the next version goes on from there. */
  #isHalted = false;
  /** Its first frame is drawn even out of view, so that the picture is there when somebody comes back. */
  #isNew = false;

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

  async replace({ module, kept }, { isFresh = false, isCurrent = () => true } = {}) {
    this.#starting?.stop();
    const runner = this.#spare;
    this.#starting = runner;
    this.#spare = newRunner();
    try {
      const state = isFresh ? undefined : await this.#running?.ask({ keep: {} }, { patience: PATIENCE });
      if (this.#starting !== runner || !isCurrent()) return;
      if (state?.error) throw new Error(state.error);
      const started = await runner.ask({ start: { module, kept, state } }, { patience: PATIENCE });
      if (!started || this.#starting !== runner || !isCurrent()) return;
      if (started.error) throw new Error(started.error);
      this.#running?.stop();
      this.#running = runner;
      this.#isHalted = false;
      this.#isNew = true;
      this.#texts = new Map(started.texts);
      this.#look = { isBox: started.box, isLitFromMiddle: started.middle };
      return started;
    } finally {
      if (this.#starting === runner) this.#starting = undefined;
      if (this.#running !== runner) runner.stop();
    }
  }

  /**
   * Keep the clock and camera across swaps. A hidden tab, and a view that is scrolled away, resumes where it left off.
   * `onFrame` gets the frame and a clock that stands still meanwhile.
   */
  async play(view, isGround, onFrame) {
    let buffer = new ArrayBuffer(0);
    let before = performance.now();
    let time = 0;
    let rested = 0;
    while (!this.#stopped) {
      const now = await new Promise(requestAnimationFrame);
      const passed = Math.max(now - before, 0);
      before = now;
      const isSeen = view.clientWidth && view.clientHeight && (view.isInView || this.#isNew);
      if (!isSeen || !this.#running || this.#isHalted) {
        rested += passed;
        continue;
      }
      const step = Math.min(passed / 1000, 1 / 20);
      time += step;
      const frame = await this.frame({ time, step, pointer: view.pointerIn(isGround()) }, buffer);
      // A runner that was replaced has taken the buffer with it.
      buffer = frame?.buffer ?? new ArrayBuffer(0);
      if (!frame) continue;
      this.#isNew = false;
      if (!frame.error) {
        for (const [place, text] of frame.texts) this.#texts.set(place, text);
        view.show(frame, this.#texts, this.#look, step);
      }
      onFrame(frame, now - rested);
    }
  }

  stop() {
    this.#stopped = true;
    this.#running?.stop();
    this.#running = undefined;
    this.#starting?.stop();
    this.#starting = undefined;
    this.#spare.stop();
  }
}
