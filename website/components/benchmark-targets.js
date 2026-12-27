// <benchmark-targets></benchmark-targets>
//
// (#10056) Chooses what the benchmarks of a page show: every target side by side, or one of them. The choice is in the
// URL (`?target=native`, `?target=all`), so a link keeps it; without one it is linear memory, js2's main target. The targets and their names are those of the conformance pages.
import { element } from "./benchmark-bar.js";
import { TARGETS } from "./benchmark-speed-data.js";

const PARAM = "target";
const ALL = "all";
const DEFAULT = "linear";
const CHANGED = "benchmark-target-changed";

/** The key of the chosen target, or null for all of them. */
export function chosenTarget() {
  const target = new URLSearchParams(location.search).get(PARAM);
  if (target === ALL) return null;
  return Object.hasOwn(TARGETS, target) ? target : DEFAULT;
}

/** Calls `show` with the chosen target, now and after every change. */
export function whenTargetChosen(show) {
  addEventListener(CHANGED, () => show(chosenTarget()));
  show(chosenTarget());
}

function withTarget(href, target) {
  const url = new URL(href, location.href);
  if (target === DEFAULT) url.searchParams.delete(PARAM);
  else url.searchParams.set(PARAM, target ?? ALL);
  return url.href;
}

const STYLE = `
  :host { display: block; }
  div {
    display: inline-flex; flex-wrap: wrap; gap: 4px; padding: 4px;
    border: 1px solid var(--line-strong, rgba(255, 255, 255, 0.2)); border-radius: 10px; background: var(--bg);
  }
  button {
    padding: 8px 16px; border: 0; border-radius: 7px; background: none; cursor: pointer;
    font: 12px var(--mono, monospace); color: var(--fg-faint);
  }
  button:hover, button[aria-pressed="true"] { color: var(--fg); }
  button[aria-pressed="true"] { background: var(--surface-hover, rgba(255, 255, 255, 0.1)); }
  @media (max-width: 640px) { button { padding: 8px 10px; } }
`;

class BenchmarkTargets extends HTMLElement {
  connectedCallback() {
    if (this.shadowRoot) return;
    const choices = [[null, "All"], ...Object.entries(TARGETS).map(([target, { label }]) => [target, label])];
    const buttons = choices.map(([target, label]) => {
      const button = element("button", "", label);
      button.type = "button";
      button.addEventListener("click", () => {
        history.replaceState(history.state, "", withTarget(location.href, target));
        dispatchEvent(new Event(CHANGED));
      });
      return button;
    });
    const group = element("div", "", ...buttons);
    group.role = "group";
    group.ariaLabel = "Compiled to";
    this.attachShadow({ mode: "open" }).append(element("style", "", STYLE), group);
    whenTargetChosen((chosen) => {
      for (const [index, [target]] of choices.entries()) buttons[index].ariaPressed = String(target === chosen);
      for (const link of document.querySelectorAll('a[href*="benchmarks/performance.html"]'))
        link.href = withTarget(link.href, chosen);
    });
  }
}

customElements.define("benchmark-targets", BenchmarkTargets);
