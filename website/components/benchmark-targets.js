// <benchmark-targets parts="target engine"></benchmark-targets>
//
// (#10056) Chooses which WebAssembly the benchmarks of a page show beside the native program: linear memory or WasmGC, in
// V8 or in Wasmtime. The choice is in the URL (`?target=wasmgc&engine=wasmtime`), so a link keeps it. `parts` leaves out
// a part that the page has no figures for.
import { element } from "./benchmark-bar.js";
import { CHOICES, choiceIn, withChoice } from "./benchmark-speed-data.js";
import { CHOICE_STYLE, choiceButtons } from "./choice-buttons.js";

const CHANGED = "benchmark-choice-changed";

/** Calls `show` with what is chosen, now and after every change. */
export function whenChosen(show) {
  addEventListener(CHANGED, () => show(choiceIn(location.href)));
  show(choiceIn(location.href));
}

const STYLE = `
  :host { display: flex; flex-wrap: wrap; gap: 12px; }
  ${CHOICE_STYLE}
  @media (max-width: 640px) { :host { gap: 6px; } .choice span { display: none; } }
`;

/** What each part is called: in front of its buttons, and for screen readers. */
const NAMES = {
  target: { name: "WebAssembly", label: "WebAssembly memory" },
  engine: { name: "in", label: "WebAssembly engine" },
};

/** A button for each value of one part of the choice. */
function partButtons(part) {
  const labels = Object.fromEntries(Object.entries(CHOICES[part]).map(([value, { label }]) => [value, label]));
  const { group, show } = choiceButtons({ ...NAMES[part], labels }, (value) => {
    const choice = { ...choiceIn(location.href), [part]: value };
    history.replaceState(history.state, "", withChoice(location.href, choice));
    dispatchEvent(new Event(CHANGED));
  });
  whenChosen((choice) => show(choice[part]));
  return group;
}

class BenchmarkTargets extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const parts = this.getAttribute("parts")?.split(" ") ?? Object.keys(CHOICES);
    const groups = parts.map(partButtons);
    this.attachShadow({ mode: "open" }).append(element("style", "", STYLE), ...groups);
    whenChosen((choice) => {
      for (const link of document.querySelectorAll('a[href*="benchmarks/performance.html"]'))
        link.href = withChoice(link.href, choice);
    });
  }
}

customElements.define("benchmark-targets", BenchmarkTargets);
