// <scene-view>: the picture of a scene, with its texts as HTML elements that stay at their places in the scene.
import { element } from "../../public/shared/element.js";
import { Camera } from "./camera.js";
import { CanvasRenderer } from "./canvas-renderer.js";
import { Renderer } from "./renderer.js";

const DENSEST = 2;

export class SceneView extends HTMLElement {
  camera = new Camera();
  /** Turns by itself until somebody takes hold of it. */
  isTurning = !matchMedia("(prefers-reduced-motion: reduce)").matches;
  /** Whether a part of it is in the browser's window. */
  isInView = false;
  #canvas = element("canvas", { tabIndex: 0 });
  #labels = element("div", { className: "labels" });
  #pointer;
  #isHeld = false;
  #observer = new IntersectionObserver((entries) => (this.isInView = entries.at(-1).isIntersecting));
  #isClosed = false;

  connectedCallback() {
    if (this.#canvas.parentNode === this) return;
    this.append(this.#canvas, this.#labels);
    this.#bindCanvas();
    this.#observer.observe(this);
    this.addEventListener("pointermove", (event) => this.#move(event));
    this.addEventListener("pointerleave", () => (this.#pointer = undefined));
  }

  #bindCanvas() {
    this.#canvas.setAttribute("aria-label", this.getAttribute("label"));
    this.#canvas.addEventListener("pointerdown", ({ pointerId }) => {
      this.#isHeld = true;
      this.isTurning = false;
      this.#canvas.setPointerCapture(pointerId);
    });
    for (const kind of ["pointerup", "pointercancel"])
      this.#canvas.addEventListener(kind, () => (this.#isHeld = false));
    this.#canvas.addEventListener("keydown", (event) => this.#key(event));
    this.#canvas.addEventListener(
      "wheel",
      (event) => {
        // Without a key the wheel scrolls the page; a pinch on a trackpad comes with Ctrl.
        if (!event.ctrlKey && !event.metaKey) return;
        event.preventDefault();
        this.camera.zoom(Math.exp(event.deltaY * 0.005));
      },
      { passive: false },
    );
  }

  /** Draws with WebGPU, and without it where the browser has none or takes it away. */
  async open() {
    try {
      this.renderer = await Renderer.create(this.#canvas);
      void this.renderer.device.lost.then(() => this.#drawWithoutGpu());
      if (this.#isClosed) this.close();
    } catch {
      this.#drawWithoutGpu();
    }
  }

  close() {
    this.#isClosed = true;
    this.#observer.disconnect();
    this.renderer?.device?.destroy();
  }

  get hasGpu() {
    return this.renderer instanceof Renderer;
  }

  /** A canvas that has been used for WebGPU cannot change to a 2D context. */
  #drawWithoutGpu() {
    if (this.#isClosed) return;
    const canvas = element("canvas", { tabIndex: 0 });
    this.#canvas.replaceWith(canvas);
    this.#canvas = canvas;
    this.#bindCanvas();
    this.renderer = new CanvasRenderer(canvas);
  }

  /** Where the pointer is in the scene, and 1; or zeros. */
  pointerIn(isGround) {
    if (!this.#pointer || this.#isHeld || !this.camera.view) return [0, 0, 0, 0];
    return [...this.camera.pointAt(...this.#pointer, isGround), 1];
  }

  /** `frame` is the answer of the running program, and `texts` are those of all labels. */
  show(frame, texts, look, step) {
    if (this.isTurning) this.camera.turn(step * 0.08, 0);
    const { clientWidth, clientHeight } = this;
    const density = Math.min(devicePixelRatio, DENSEST);
    const [width, height] = [clientWidth, clientHeight].map((size) => Math.max(1, Math.round(size * density)));
    if (this.#canvas.width !== width) this.#canvas.width = width;
    if (this.#canvas.height !== height) this.#canvas.height = height;
    this.renderer.draw({ camera: this.camera, buffer: frame.buffer, count: frame.count, ...look });

    while (this.#labels.childElementCount < frame.labels.length) this.#labels.append(element("span"));
    while (this.#labels.childElementCount > frame.labels.length) this.#labels.lastChild.remove();
    frame.labels.forEach((point, index) => {
      const label = this.#labels.children[index];
      const text = texts.get(index) ?? "";
      if (label.textContent !== text) label.textContent = text;
      const place = this.camera.placeOf(point);
      label.hidden = !place || !text;
      if (place)
        label.style.transform = `translate(${place[0] * clientWidth}px, ${place[1] * clientHeight}px) translate(-50%, -100%)`;
    });
  }

  #move({ clientX, clientY, movementX, movementY }) {
    const { left, top, width, height } = this.getBoundingClientRect();
    this.#pointer = [(clientX - left) / width, (clientY - top) / height];
    if (this.#isHeld) this.camera.turn(-movementX * 0.006, movementY * 0.006);
  }

  #key(event) {
    const turns = { ArrowLeft: [-0.1, 0], ArrowRight: [0.1, 0], ArrowUp: [0, 0.1], ArrowDown: [0, -0.1] };
    const zooms = { "+": 0.9, "=": 0.9, "-": 1.1 };
    if (turns[event.key]) this.camera.turn(...turns[event.key]);
    else if (zooms[event.key]) this.camera.zoom(zooms[event.key]);
    else return;
    this.isTurning = false;
    event.preventDefault();
  }
}

customElements.define("scene-view", SceneView);
