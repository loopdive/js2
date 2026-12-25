// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9261) The memory model that programs are compiled for. The names and `?backend=` are those of the website. */

const BACKENDS = {
  wasmgc: { label: "WasmGC", note: "browsers, Node.js", target: "standalone" },
  linear: { label: "Linear memory", note: "any Wasm runtime", target: "linear" },
} as const;

type Backend = keyof typeof BACKENDS;

const DEFAULT: Backend = "wasmgc";

export function selectedBackend(): (typeof BACKENDS)[Backend] {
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
