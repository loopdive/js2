// Two ways to show a result. The card needs a "filed" value, the table takes any.
import type { Value } from "../host/pipeline.ts";
import { el, Part } from "./part.ts";

export class FilingCard extends Part<Value> {
  protected readonly styles = `
    article { background: var(--panel); border-radius: 4px; padding: 1.25rem; }
    .total { font: 600 2.5rem/1.05 var(--display); margin: .25rem 0 .75rem; }
    .status { display: inline-block; padding: .2rem .6rem; border-radius: 4px; background: var(--slate); color: var(--on-slate); font-weight: 600; }
    .review { background: var(--red); color: var(--on-red); }
    ul { margin: .75rem 0 0; padding-left: 1.1rem; }
    p { overflow-wrap: anywhere; }
  `;

  protected draw(filed: Value) {
    const total = Number(filed.total).toLocaleString("en", { minimumFractionDigits: 2 });
    const isReady = filed.status === "ready";
    return [
      el(
        "article",
        {},
        el("p", {}, String(filed.sender)),
        el("p", { className: "total" }, `${total} EUR`),
        el("p", { className: isReady ? "status" : "status review" }, isReady ? "Ready to pay" : "Look at this first"),
        el("ul", {}, ...(filed.problems as string[]).map((problem) => el("li", {}, problem))),
        el("label", {}, "Proposed place"),
        el("p", {}, String(filed.target)),
      ),
    ];
  }
}

export class ValueTable extends Part<Value> {
  protected readonly styles = `
    dl { border-top: 1px solid var(--line); }
    div { display: grid; grid-template-columns: 6rem minmax(0, 1fr); gap: .75rem; padding: .5rem 0; border-bottom: 1px solid var(--line); }
    dt { font-weight: 600; }
    dd { overflow-wrap: anywhere; white-space: pre-wrap; }
  `;

  protected draw(value: Value) {
    const rows = Object.entries(value).map(([property, content]) =>
      el(
        "div",
        {},
        el("dt", {}, property),
        el("dd", {}, typeof content === "string" ? content : JSON.stringify(content)),
      ),
    );
    return [el("dl", {}, ...rows)];
  }
}
