import "../../components/site-nav.js";
import "../../public/shared/code-editor.js";
import { choice } from "../../public/shared/demo.js";
import { element } from "../../public/shared/element.js";
import { LiveProgram } from "./live-program.js";
import { SCENES } from "./scenes.js";
import "./scene-view.js";

const byId = (id) => document.getElementById(id);
const view = byId("view");
const editor = byId("editor");

/** A text that is wrong for a moment, while somebody types, is no news. */
const CALM = 700;
const FRAMES_PER_REPORT = 30;

let scene;
/** The version that has started and is not on the screen yet. */
let arriving;
let errorTimer;

const milliseconds = (value) => `${value < 10 ? value.toFixed(1) : Math.round(value)} ms`;
const kilobytes = (bytes) => `${Math.round(bytes / 1000)} kB`;

function showError(error) {
  clearTimeout(errorTimer);
  const show = () => {
    editor.mark(error?.line);
    byId("error").hidden = !error;
    if (error) byId("error").textContent = `${error.line ? `Line ${error.line}: ` : ""}${error.message}`;
  };
  if (error) errorTimer = setTimeout(show, CALM);
  else show();
}

const program = new LiveProgram({
  onError: showError,
  onSwap(version) {
    showError();
    byId("printed").textContent = "";
    arriving = version;
    take(version);
  },
});

function take({ output }) {
  if (output) byId("printed").textContent = (byId("printed").textContent + output).slice(-2000);
  byId("printed").hidden = !byId("printed").textContent;
}

function reportSwap({ asked, compileTime, size }) {
  byId("swap").textContent =
    `On the screen after ${milliseconds(performance.now() - asked)}, ` +
    `${milliseconds(compileTime)} of it compiling. The module has ${kilobytes(size)}.`;
}

function edit(options) {
  clearTimeout(errorTimer);
  return program.show(editor.value, options);
}

function choose(chosen) {
  scene = chosen;
  byId("play-python").href = `../../playground/?example=python/3d/${scene.id}.py`;
  byId("play-js").href = `../../playground/?example=js/3d/${scene.id}.js`;
  Object.assign(view.camera, { distance: scene.distance, pitch: scene.pitch });
  editor.value = scene.source;
  byId("edits").replaceChildren(
    ...scene.edits.map(({ title, from, to }) => {
      const button = element("button", { type: "button", textContent: title });
      button.addEventListener("click", () => editor.replace(to, from) || editor.replace(from, to));
      return button;
    }),
  );
  showEdits();
  return edit({ isFresh: true });
}

function showEdits() {
  scene.edits.forEach(({ to }, index) => {
    byId("edits").children[index].setAttribute("aria-pressed", editor.value.includes(to));
  });
}

function run() {
  let sums;
  return program.play(
    view,
    () => scene.isGround,
    (frame, now) => {
      take(frame);
      if (frame.error) return showError({ message: frame.error });
      if (arriving) {
        reportSwap(arriving);
        arriving = undefined;
        sums = { update: 0, read: 0, frames: 0, since: now };
      }
      sums.update += frame.updateTime;
      sums.read += frame.readTime;
      if (++sums.frames < FRAMES_PER_REPORT) return;
      const { update, read, frames, since } = sums;
      byId("speed").textContent =
        `${frame.count.toLocaleString("en-US")} things, ${Math.round((frames * 1000) / (now - since))} frames per second. ` +
        `For each frame Python calculates ${(update / frames).toFixed(2)} ms, and the page reads the result in ${(read / frames).toFixed(2)} ms.`;
      sums = { update: 0, read: 0, frames: 0, since: now };
    },
  );
}

async function main() {
  const device = await view.open();
  device.lost.then(({ message }) => (byId("swap").textContent = `The graphics processor stopped: ${message}`));
  const all = choice(SCENES, ({ title }) => title, choose);
  byId("scenes").replaceChildren(...all.buttons);
  editor.addEventListener("input", () => {
    showEdits();
    edit();
  });
  byId("restart").addEventListener("click", () => edit({ isFresh: true }));
  const named = SCENES.findIndex(({ id }) => `#${id}` === location.hash);
  all.press(Math.max(named, 0));
  await run();
}

main().catch(({ message }) => {
  byId("swap").textContent = "";
  byId("edits").parentElement.remove();
  editor.value = SCENES[0].source;
  view.replaceChildren(
    element("p", {
      className: "no-picture",
      textContent: `${message} The scenes need WebGPU: a current Chrome, Edge or Safari, or Firefox on Windows and Macs.`,
    }),
  );
});
