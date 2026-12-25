import type { Value } from "../host/pipeline.ts";
import { el, Part } from "./part.ts";

export interface Sample {
  document: Value;
  /** What a model answered for this document, as JSON text. */
  answer: string;
}

/** Gives documents: samples to choose from, with their text and the model's answer to change. */
export class DocumentSource extends Part<Sample[]> {
  protected readonly styles = `
    nav { display: flex; flex-wrap: wrap; gap: .4rem; }
    button[aria-pressed=true] { background: var(--ink); color: var(--paper); border-color: var(--ink); }
  `;

  protected draw(samples: Sample[]) {
    const text = el("textarea", { id: "text", rows: 11, spellcheck: false });
    const answer = el("textarea", { id: "answer", rows: 8, spellcheck: false });
    let name = "";
    const tell = () => this.tell({ document: { name, text: text.value }, answer: answer.value });
    const choose = ({ document, answer: known }: Sample) => {
      name = String(document.name);
      text.value = String(document.text);
      answer.value = known;
      for (const button of buttons) button.ariaPressed = String(button.textContent === name);
      tell();
    };
    const buttons = samples.map((sample) =>
      el("button", { type: "button", onclick: () => choose(sample) }, String(sample.document.name)),
    );
    text.oninput = answer.oninput = tell;
    queueMicrotask(() => choose(samples[0]!));
    return [
      el("h2", {}, "New document"),
      el("nav", {}, ...buttons),
      el("label", { htmlFor: "text" }, "Text"),
      text,
      el("label", { htmlFor: "answer" }, "What the model answers"),
      answer,
    ];
  }
}
