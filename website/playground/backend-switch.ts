// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9261) The memory model that programs are compiled for. The names and `?backend=` are those of the website. */
import "../components/t262-view-state.js";

type Backend = "wasmgc" | "linear";
type Choice<Target> = { readonly label: string; readonly note: string; readonly target: Target };
type Choices = { readonly wasmgc: Choice<"standalone">; readonly linear: Choice<"linear"> };

/** The website also knows native programs, which a page cannot run. */
const { wasmgc, linear } = (globalThis as unknown as { t262ViewState: { BACKENDS: Choices } }).t262ViewState.BACKENDS;
const BACKENDS: Choices = { wasmgc, linear };

const DEFAULT: Backend = "wasmgc";

export function selectedBackend(): Choices[Backend] {
  const name = new URLSearchParams(location.search).get("backend") ?? "";
  return BACKENDS[Object.hasOwn(BACKENDS, name) ? (name as Backend) : DEFAULT];
}

/** Fills `node` with the switch. A choice stays in the page, because the editor may hold unsaved text. */
export function renderBackendSwitch(node: HTMLElement, onChange: () => void): void {
  const buttons = Object.entries(BACKENDS).map(([name, backend]) => {
    const button = document.createElement("button");
    button.textContent = backend.label;
    button.title = backend.note;
    button.addEventListener("click", () => {
      if (selectedBackend() === backend) return;
      const url = new URL(location.href);
      if (name === DEFAULT) url.searchParams.delete("backend");
      else url.searchParams.set("backend", name);
      history.replaceState(history.state, "", url);
      showSelected();
      onChange();
    });
    return { button, backend };
  });
  const showSelected = (): void => {
    for (const { button, backend } of buttons)
      button.setAttribute("aria-pressed", String(backend === selectedBackend()));
  };
  showSelected();
  node.replaceChildren(...buttons.map(({ button }) => button));
}
