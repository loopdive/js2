// <benchmark-targets></benchmark-targets>
//
// (#10056) Chooses which WebAssembly the benchmarks of a page show beside the native program: linear memory or WasmGC, in
// V8 or in Wasmtime. The choice is in the URL (`?target=wasmgc&engine=wasmtime`), so a link keeps it.
import { element } from "./benchmark-bar.js";
import { CHOICES, choiceIn, withChoice } from "./benchmark-speed-data.js";

const CHANGED = "benchmark-choice-changed";

/** Calls `show` with what is chosen, now and after every change. */
export function whenChosen(show) {
  addEventListener(CHANGED, () => show(choiceIn(location.href)));
  show(choiceIn(location.href));
}

const STYLE = `
  :host { display: flex; flex-wrap: wrap; gap: 12px; }
  div {
    display: inline-flex; flex-wrap: wrap; gap: 4px; padding: 4px;
    border: 1px solid var(--line-strong, rgba(255, 255, 255, 0.2)); border-radius: 10px; background: var(--bg);
  }
  span { align-self: center; padding: 0 4px 0 10px; font: 12px var(--mono, monospace); color: var(--fg-faint); }
  button {
    padding: 8px 16px; border: 0; border-radius: 7px; background: none; cursor: pointer;
    font: 12px var(--mono, monospace); color: var(--fg-faint);
  }
  button:hover, button[aria-pressed="true"] { color: var(--fg); }
  button[aria-pressed="true"] { background: var(--surface-hover, rgba(255, 255, 255, 0.1)); }
  @media (max-width: 640px) {
    :host { gap: 6px; }
    button { padding: 8px; font-size: 11px; }
    span { display: none; }
  }
`;

/** The visible name of each part. */
const NAMES = { target: "WebAssembly", engine: "in" };

/** A button for each value of one part of the choice. */
function buttonGroup([part, values]) {
  const buttons = Object.entries(values).map(([value, { label }]) => {
    const button = element("button", "", label);
    button.type = "button";
    button.addEventListener("click", () => {
      const choice = { ...choiceIn(location.href), [part]: value };
      history.replaceState(history.state, "", withChoice(location.href, choice));
      dispatchEvent(new Event(CHANGED));
    });
    whenChosen((choice) => (button.ariaPressed = String(choice[part] === value)));
    return button;
  });
  const group = element("div", "", element("span", "", NAMES[part]), ...buttons);
  group.role = "group";
  group.ariaLabel = part === "engine" ? "WebAssembly engine" : "WebAssembly memory";
  return group;
}

class BenchmarkTargets extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const groups = Object.entries(CHOICES).map(buttonGroup);
    this.attachShadow({ mode: "open" }).append(element("style", "", STYLE), ...groups);
    whenChosen((choice) => {
      for (const link of document.querySelectorAll('a[href*="benchmarks/performance.html"]'))
        link.href = withChoice(link.href, choice);
    });
  }
}

customElements.define("benchmark-targets", BenchmarkTargets);
