// A Preview lives as long as its example. Every successful edit only replaces the WebAssembly instance.
import { ScenePlayer } from "../demos/python-scene/scene-player.js";
import { SceneView } from "../demos/python-scene/scene-view.js";
import "../demos/python-scene/scene-view.css";
import { CanvasRenderer } from "./canvas-renderer.js";

export class ScenePreview {
  #view = new SceneView();
  #player = new ScenePlayer();
  #notice = document.createElement("div");
  #stopped = false;
  #ready;

  constructor(panel, scene, onOutput, onError) {
    const view = this.#view;
    Object.assign(view.camera, { distance: scene.distance, pitch: scene.pitch });
    view.setAttribute("label", `${scene.title}. Drag or use arrow keys to rotate, plus and minus to zoom.`);
    this.#notice.className = "scene-error";
    this.#notice.setAttribute("role", "alert");
    panel.replaceChildren(view, this.#notice);
    this.#ready = this.#open();
    this.#ready
      .then(() =>
        this.#player.play(
          view,
          () => scene.isGround,
          (frame) => {
            if (frame.output) onOutput(frame.output);
            if (frame.error) onError(frame.error);
          },
        ),
      )
      .catch((error) => {
        if (!this.#stopped) onError(error.message);
      });
  }

  async #open() {
    const view = this.#view;
    const useCanvas = () => {
      if (!this.#stopped) view.useCanvas(CanvasRenderer);
    };
    try {
      const device = await view.open();
      if (this.#stopped) device.destroy();
      else device.lost.then(useCanvas);
    } catch {
      useCanvas();
    }
  }

  notice(text) {
    this.#notice.textContent = text;
  }

  async show(module, kept, isCurrent) {
    await this.#ready;
    if (this.#stopped || !isCurrent()) return;
    return this.#player.replace({ module, kept }, { isCurrent });
  }

  stop() {
    this.#stopped = true;
    this.#player.stop();
    this.#view.renderer?.device?.destroy();
    this.#view.remove();
    this.#notice.remove();
  }
}
