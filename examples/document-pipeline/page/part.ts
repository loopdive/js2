// What all components of the page share. A component gets data through `value` and tells of new data with a "value"
// event, so any of them can be exchanged for another that takes or gives the same shape.
const STYLE = `
  :host { display: block; min-width: 0; }
  * { box-sizing: border-box; font: inherit; color: inherit; }
  h2, h3, p, ol, ul, dl, dd { margin: 0; padding: 0; }
  h2 { font: 600 1.25rem/1.2 var(--display); margin-bottom: .75rem; }
  small { font-size: .8125rem; color: var(--soft); }
  label { display: block; font-size: .875rem; font-weight: 600; margin: .75rem 0 .25rem; }
  button, select, textarea { background: var(--paper); border: 1px solid var(--line); border-radius: 4px; }
  button, select { min-height: 44px; padding: 0 .75rem; cursor: pointer; }
  button:disabled { opacity: .35; cursor: default; }
  textarea { display: block; width: 100%; padding: .6rem; resize: vertical;
    font: 400 1rem/1.45 ui-monospace, monospace; }
  :focus-visible { outline: 3px solid var(--slate); outline-offset: 1px; }
  pre { margin: .4rem 0 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 400 .8125rem/1.45 ui-monospace, monospace; }
`;

type Child = Node | string;

/** An element with properties and children. Text only ever becomes a text node, never markup. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  properties: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const element = Object.assign(document.createElement(tag), properties);
  element.append(...children);
  return element;
}

export abstract class Part<Taken> extends HTMLElement {
  private readonly root = this.attachShadow({ mode: "open" });
  private taken?: Taken;

  protected abstract readonly styles: string;
  protected abstract draw(value: Taken): Child[];

  get value(): Taken | undefined {
    return this.taken;
  }

  set value(value: Taken) {
    this.taken = value;
    this.root.replaceChildren(el("style", {}, STYLE + this.styles), ...this.draw(value));
  }

  protected tell(detail: unknown): void {
    this.dispatchEvent(new CustomEvent("value", { detail }));
  }
}
