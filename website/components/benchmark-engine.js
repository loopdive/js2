// <benchmark-engine></benchmark-engine>
//
// (#10056) Chooses the engine that the benchmarks of a page run their WebAssembly in, V8 or Wasmtime. The choice is in the
// URL (`?engine=wasmtime`), so a link keeps it. The target is chosen in <site-nav>, for the whole website.
import { element } from "./benchmark-bar.js";
import { ENGINES, engineIn, withEngine } from "./benchmark-speed-data.js";
import { CHOICE_STYLE, choiceButtons } from "./choice-buttons.js";

const CHANGED = "benchmark-engine-changed";

/** Calls `show` with the chosen target, engine and kind of bars, now and after every change of one of them. */
export function whenChosen(show) {
  const { targets, bars } = globalThis.t262ViewState;
  const showChosen = () => show({ target: targets.read(), engine: engineIn(location.href), bars: bars.read() });
  targets.onChange(showChosen);
  bars.onChange(showChosen);
  addEventListener(CHANGED, showChosen);
  showChosen();
}

const LABELS = Object.fromEntries(Object.entries(ENGINES).map(([engine, { label }]) => [engine, label]));

class BenchmarkEngine extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const { group, show } = choiceButtons({ name: "WebAssembly in", labels: LABELS }, (engine) => {
      history.replaceState(history.state, "", withEngine(location.href, engine));
      dispatchEvent(new Event(CHANGED));
    });
    this.attachShadow({ mode: "open" }).append(element("style", "", CHOICE_STYLE), group);
    whenChosen(({ engine }) => {
      show(engine);
      for (const link of document.querySelectorAll('a[href*="benchmarks/performance.html"]'))
        link.href = withEngine(link.href, engine);
    });
  }
}

customElements.define("benchmark-engine", BenchmarkEngine);
