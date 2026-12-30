// A scene, its Python code to edit, and edits for those who don't want to type.
import "../../public/shared/code-editor.js";
import { choice } from "../../public/shared/demo.js";
import { element, kilobytes } from "../../public/shared/element.js";
import { LiveProgram } from "./live-program.js";
import { SCENES } from "./scenes.js";
import "./scene-view.js";

/** A text that is wrong for a moment, while somebody types, is no news. */
const CALM = 700;
const FRAMES_PER_REPORT = 30;

const milliseconds = (value) => `${value < 10 ? value.toFixed(1) : Math.round(value)} ms`;

/** An element of the page's own, which only gets its label as an attribute. */
function labelled(tag, attributes) {
  const node = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
  return node;
}

export class SceneDemo {
  #view = labelled("scene-view", { label: "The scene. Arrow keys turn it, plus and minus zoom." });
  #editor = labelled("code-editor", { language: "py", label: "The Python code of the scene" });
  #scenes = element("div", { className: "actions" });
  #edits = element("div", { className: "actions" });
  #editBar = element(
    "div",
    { className: "edits" },
    element("span", { className: "facts", textContent: "Try an edit" }),
  );
  #error = element("pre", { className: "error", role: "alert", hidden: true });
  #swap = element("p", { className: "status", role: "status" });
  #speed = element("p", { className: "status" });
  #printed = element("pre", { hidden: true });
  #errorTimer;
  #scene;
  #program;
  /** The version that has started and is not on the screen yet. */
  #arriving;

  /** `onChoose` gets each scene that is chosen. */
  constructor(root, { onChoose = () => {} } = {}) {
    this.onChoose = onChoose;
    const restart = element("button", { type: "button", textContent: "Start over" });
    restart.addEventListener("click", () => this.#edit({ isFresh: true }));
    this.#editBar.append(this.#edits, restart);
    this.#editor.addEventListener("input", () => {
      this.#showEdits();
      this.#edit();
    });
    const stage = element("div", { className: "stage" }, this.#view, this.#editor);
    root.append(this.#scenes, stage, this.#error, this.#editBar, this.#swap, this.#speed, this.#printed);
    this.#editor.value = SCENES[0].source;
  }

  /** Runs the scene `id`, else the first one, until the page closes. */
  async start(id) {
    this.#swap.textContent = "Loading the compiler …";
    try {
      const device = await this.#view.open();
      device.lost.then(({ message }) => (this.#swap.textContent = `The graphics processor stopped: ${message}`));
      this.#program = new LiveProgram({
        onError: (error) => this.#showError(error),
        onSwap: (version) => {
          this.#showError();
          this.#printed.textContent = "";
          this.#arriving = version;
          this.#take(version);
        },
      });
      const all = choice(
        SCENES,
        ({ title }) => title,
        (scene) => this.#choose(scene),
      );
      this.#scenes.replaceChildren(...all.buttons);
      const named = SCENES.findIndex((scene) => scene.id === id);
      all.press(Math.max(named, 0));
      await this.#run();
    } catch ({ message }) {
      this.#swap.textContent = "";
      this.#editBar.remove();
      this.#view.replaceChildren(
        element("p", {
          className: "no-picture",
          textContent: `${message} The scenes need WebGPU: a current Chrome, Edge or Safari, or Firefox on Windows and Macs.`,
        }),
      );
    }
  }

  #choose(scene) {
    this.#scene = scene;
    this.onChoose(scene);
    Object.assign(this.#view.camera, { distance: scene.distance, pitch: scene.pitch });
    this.#editor.value = scene.source;
    this.#edits.replaceChildren(
      ...scene.edits.map(({ title, from, to }) => {
        const button = element("button", { type: "button", textContent: title });
        button.addEventListener("click", () => this.#editor.replace(to, from) || this.#editor.replace(from, to));
        return button;
      }),
    );
    this.#showEdits();
    this.#edit({ isFresh: true });
  }

  #edit(options) {
    clearTimeout(this.#errorTimer);
    this.#program?.show(this.#editor.value, options);
  }

  #showEdits() {
    this.#scene?.edits.forEach(({ to }, index) => {
      this.#edits.children[index].setAttribute("aria-pressed", this.#editor.value.includes(to));
    });
  }

  #showError(error) {
    clearTimeout(this.#errorTimer);
    const show = () => {
      this.#editor.mark(error?.line);
      this.#error.hidden = !error;
      if (error) this.#error.textContent = `${error.line ? `Line ${error.line}: ` : ""}${error.message}`;
    };
    if (error) this.#errorTimer = setTimeout(show, CALM);
    else show();
  }

  #take({ output }) {
    if (output) this.#printed.textContent = (this.#printed.textContent + output).slice(-2000);
    this.#printed.hidden = !this.#printed.textContent;
  }

  #reportSwap({ asked, compileTime, size }) {
    this.#swap.textContent =
      `On the screen after ${milliseconds(performance.now() - asked)}, ` +
      `${milliseconds(compileTime)} of it compiling. The module has ${kilobytes(size)}.`;
  }

  #run() {
    let sums;
    return this.#program.play(
      this.#view,
      () => this.#scene.isGround,
      (frame, now) => {
        this.#take(frame);
        if (frame.error) return this.#showError({ message: frame.error });
        if (this.#arriving) {
          this.#reportSwap(this.#arriving);
          this.#arriving = undefined;
          sums = { update: 0, read: 0, frames: 0, since: now };
        }
        sums.update += frame.updateTime;
        sums.read += frame.readTime;
        if (++sums.frames < FRAMES_PER_REPORT) return;
        this.#reportSpeed(frame.count, sums, now);
        sums = { update: 0, read: 0, frames: 0, since: now };
      },
    );
  }

  #reportSpeed(count, { update, read, frames, since }, now) {
    this.#speed.textContent =
      `${count.toLocaleString("en-US")} things, ${Math.round((frames * 1000) / (now - since))} frames per second. ` +
      `For each frame Python calculates ${(update / frames).toFixed(2)} ms, and the page reads the result in ${(read / frames).toFixed(2)} ms.`;
  }
}
