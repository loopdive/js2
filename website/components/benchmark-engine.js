// <benchmark-engine></benchmark-engine>
//
// (#10056) Chooses the engine that the benchmarks of a page run their WebAssembly in, V8 or Wasmtime. The choice is in the
// URL (`?engine=wasmtime`), so a link keeps it. Beside it stands whether the sizes count the engine (#11082). The target is
// chosen in <site-nav>, for the whole website.
import { element } from "./benchmark-bar.js";
import { ENGINES, engineIn, loadEngines, withEngine } from "./benchmark-speed-data.js";
import { CHOICE_STYLE, choiceButtons } from "./choice-buttons.js";

const CHANGED = "benchmark-engine-changed";

/**
 * Calls `show` with the chosen target, engine, kind of bars and the `engines` that the sizes count, once their sizes have
 * loaded and after every change.
 */
export async function whenChosen(show) {
  const { targets, bars, sizes } = globalThis.t262ViewState;
  const all = await loadEngines();
  const showChosen = () =>
    show({
      target: targets.read(),
      engine: engineIn(location.href),
      bars: bars.read(),
      engines: sizes.read() === "engine" ? all : {},
    });
  for (const choice of [targets, bars, sizes]) choice.onChange(showChosen);
  addEventListener(CHANGED, showChosen);
  showChosen();
}

/** The buttons that choose whether the sizes count the engine, on every page. */
export function sizeButtons() {
  const { sizes } = globalThis.t262ViewState;
  const { group, show } = choiceButtons({ name: "Size", labels: sizes.labels }, sizes.choose);
  const showChosen = () => show(sizes.read());
  sizes.onChange(showChosen);
  showChosen();
  return group;
}

const STYLE = `
  ${CHOICE_STYLE}
  :host { display: flex; flex-wrap: wrap; justify-content: center; gap: 8px; }
`;

const LABELS = Object.fromEntries(Object.entries(ENGINES).map(([engine, { label }]) => [engine, label]));

class BenchmarkEngine extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const { group, show } = choiceButtons({ name: "WebAssembly in", labels: LABELS }, (engine) => {
      history.replaceState(history.state, "", withEngine(location.href, engine));
      dispatchEvent(new Event(CHANGED));
    });
    this.attachShadow({ mode: "open" }).append(element("style", "", STYLE), group, sizeButtons());
    whenChosen(({ engine }) => {
      show(engine);
      for (const link of document.querySelectorAll('a[href*="benchmarks/performance.html"]'))
        link.href = withEngine(link.href, engine);
    });
  }
}

customElements.define("benchmark-engine", BenchmarkEngine);
