// Keeps the game running while its pieces are exchanged.
const PATIENCE = 3000;
/** The camera comes last: it follows what the others did in this frame. */
const FIRST = ["weather", "ruins", "gate", "lights"];
const LAST = ["ship", "camera"];

/** A worker that is asked questions and ended when an answer takes too long. */
class Asked {
  waiting = new Map();
  count = 0;

  constructor(worker) {
    this.worker = worker;
    this.worker.onmessage = ({ data: { id, answer } }) => {
      this.waiting.get(id)?.(answer);
      this.waiting.delete(id);
    };
    this.worker.onerror = (event) => this.end(event.message || "A part of the page did not load");
  }

  ask(message, limit) {
    if (this.ended) return Promise.resolve({ error: this.ended });
    return new Promise((resolve) => {
      const id = ++this.count;
      const timer =
        limit && setTimeout(() => this.end("It gave no answer for 3 seconds, so the page stopped it", true), limit);
      this.waiting.set(id, (answer) => {
        clearTimeout(timer);
        resolve(answer);
      });
      this.worker.postMessage({ id, ...message });
    });
  }

  end(reason, isHung = false) {
    this.ended ??= reason;
    this.worker.terminate();
    for (const resolve of this.waiting.values()) resolve({ error: reason, isHung });
    this.waiting.clear();
  }
}

const startGame = () => new Asked(new Worker(new URL("./game-worker.js", import.meta.url), { type: "module" }));

export class LiveGame {
  /** Each piece: its text, module, size and compile time. */
  pieces = new Map();
  states = {};
  past = [];
  made = new Map();
  isSwapping = false;

  /** `ready` has the modules of the first pieces by their text. `on.failed(id, message)`: a piece was stopped. */
  constructor(ready, on) {
    for (const [source, built] of Object.entries(ready)) this.made.set(source, built);
    this.on = on;
    this.compiler = new Asked(new Worker(new URL("./compile-worker.ts", import.meta.url), { type: "module" }));
    this.worker = startGame();
  }

  order() {
    const others = [...this.pieces.keys()].filter((id) => !FIRST.includes(id) && !LAST.includes(id));
    return [...FIRST, ...others, ...LAST];
  }

  /** The module of a text. Errors name the line and show its code. */
  async build(text) {
    const known = this.made.get(text);
    if (known) return known;
    const { binary, time, errors, error } = await this.compiler.ask({ piece: text });
    if (!binary) {
      const lines = text.split("\n");
      const said = (errors ?? [{ message: error }])
        .slice(0, 12)
        .map(({ line, message }) =>
          line ? `line ${line}: ${message}\n    ${lines[line - 1].trim().slice(0, 160)}` : message,
        );
      return { errors: [...new Set(said)] };
    }
    const module = await WebAssembly.compile(binary);
    const built = { module, size: binary.length, time };
    this.made.set(text, built);
    return built;
  }

  /**
   * Compiles `changes` ({ id: text, or null to take the piece away }) while the game goes on, then swaps all of them
   * in between two frames. Answers `{ errors }` or `{ done }`; after errors the game is as it was.
   */
  async change(changes, { isUndo = false } = {}) {
    const fresh = [];
    for (const [id, text] of Object.entries(changes)) {
      const built = text === null ? {} : await this.build(text);
      if (built.errors) return { errors: built.errors.map((message) => `${id}: ${message}`), kind: "compile" };
      fresh.push({ id, text, built });
    }
    while (this.isSwapping) await new Promise((done) => setTimeout(done, 10));
    this.isSwapping = true;
    try {
      const before = Object.fromEntries(fresh.map(({ id }) => [id, this.pieces.get(id)]));
      const done = [];
      for (const { id, text, built } of fresh) {
        if (text === null) this.pieces.delete(id);
        const running = this.pieces.get(id);
        this.pieces.set(id, { text, ...built });
        const order = this.order();
        if (text === null) this.pieces.delete(id);
        const answer = await this.worker.ask(
          { call: "swap", question: { id, module: built.module, order, saved: running ? undefined : this.states[id] } },
          PATIENCE,
        );
        if (answer.error) {
          if (answer.isHung) await this.restart(before);
          else await this.back(before, done);
          return { errors: [`${id}: ${answer.error}`], kind: "run" };
        }
        done.push({
          id,
          kept: answer.kept,
          all: answer.all,
          size: built.size,
          time: built.time,
          isRemoved: text === null,
        });
      }
      if (!isUndo)
        this.past.push(Object.fromEntries(Object.entries(before).map(([id, piece]) => [id, piece?.text ?? null])));
      return { done };
    } finally {
      this.isSwapping = false;
    }
  }

  async back(before, done) {
    for (const [id, piece] of Object.entries(before)) {
      if (piece) this.pieces.set(id, piece);
      else this.pieces.delete(id);
      if (done.some((entry) => entry.id === id))
        await this.worker.ask({ call: "swap", question: { id, module: piece?.module, order: this.order() } }, PATIENCE);
    }
  }

  /** A new worker with the pieces from before and the last states that were saved. */
  async restart(before = {}) {
    for (const [id, piece] of Object.entries(before)) {
      if (piece) this.pieces.set(id, piece);
      else this.pieces.delete(id);
    }
    this.worker = startGame();
    for (const id of this.order())
      if (this.pieces.has(id))
        await this.worker.ask(
          {
            call: "swap",
            question: { id, module: this.pieces.get(id).module, order: this.order(), saved: this.states[id] },
          },
          PATIENCE,
        );
  }

  async undo() {
    const last = this.past.pop();
    return last && { ...(await this.change(last, { isUndo: true })), ids: Object.keys(last) };
  }

  /** One frame of the game, or undefined while a piece is being exchanged. */
  async frame(dt, input) {
    if (this.isSwapping) return undefined;
    const { worker } = this;
    const answer = await worker.ask({ call: "frame", question: { dt, input } }, PATIENCE);
    if (answer.error) {
      if (worker !== this.worker || this.isSwapping) return undefined;
      // One of the pieces never ended. The newest change is taken back, and the game goes on from its last save.
      const last = this.past.pop() ?? {};
      this.isSwapping = true;
      await this.restart(
        Object.fromEntries(
          await Promise.all(
            Object.entries(last).map(async ([id, text]) => [
              id,
              text === null ? undefined : { text, ...(await this.build(text)) },
            ]),
          ),
        ),
      );
      this.isSwapping = false;
      this.on.failed(Object.keys(last).join(", "), answer.error);
      return undefined;
    }
    for (const { id, message } of answer.failed) {
      const text = this.pieces.get(id)?.text;
      this.pieces.delete(id);
      this.on.failed(id, message, text);
    }
    return answer;
  }

  async save() {
    if (this.isSwapping) return;
    const states = await this.worker.ask({ call: "states" }, PATIENCE);
    if (!states.error) Object.assign(this.states, states);
  }
}
