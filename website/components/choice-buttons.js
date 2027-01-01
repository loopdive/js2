// A row of buttons of which one is chosen: the targets of the benchmarks, the order and the filters of the npm page.
import { element } from "./benchmark-bar.js";

export const CHOICE_STYLE = `
  .choice {
    display: inline-flex; flex-wrap: wrap; gap: 4px; padding: 4px;
    border: 1px solid var(--line-strong, rgba(255, 255, 255, 0.2)); border-radius: 10px; background: var(--bg);
  }
  .choice span { align-self: center; padding: 0 4px 0 10px; font: 12px var(--mono, monospace); color: var(--fg-faint); }
  .choice button {
    padding: 8px 16px; border: 0; border-radius: 7px; background: none; cursor: pointer;
    font: 12px var(--mono, monospace); color: var(--fg-faint);
  }
  .choice button:hover, .choice button[aria-pressed="true"] { color: var(--fg); }
  .choice button[aria-pressed="true"] { background: var(--surface-hover, rgba(255, 255, 255, 0.1)); }
  @media (max-width: 640px) { .choice button { padding: 8px; font-size: 11px; } }
`;

/**
 * Buttons for `labels`, an object from value to label, after the visible `name`. `choose` gets the value of a pressed
 * button. `show` marks the chosen one.
 */
export function choiceButtons({ name = "", label = name, labels }, choose) {
  const buttons = new Map(
    Object.entries(labels).map(([value, text]) => {
      const button = element("button", "", text);
      button.type = "button";
      button.addEventListener("click", () => choose(value));
      return [value, button];
    }),
  );
  const group = element("div", "choice", ...(name ? [element("span", "", name)] : []), ...buttons.values());
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  const show = (chosen) => {
    for (const [value, button] of buttons) button.setAttribute("aria-pressed", String(value === chosen));
  };
  return { group, show };
}
