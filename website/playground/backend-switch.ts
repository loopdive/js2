// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9261) The memory model that programs are compiled for. The names and `?backend=` are those of the website. */
import "../components/t262-view-state.js";

type Backend = "wasmgc" | "linear";
type Choice<Target> = { readonly label: string; readonly note: string; readonly target: Target };
type Choices = { readonly wasmgc: Choice<"standalone">; readonly linear: Choice<"linear"> };

/** The website also knows native programs, which a page cannot run. */
interface ViewState {
  readonly BACKENDS: Choices;
  read(): { readonly target: string };
  readonly targets: { onChange(changed: () => void): void };
}
const { t262ViewState } = globalThis as unknown as { t262ViewState: ViewState };
const { wasmgc, linear } = t262ViewState.BACKENDS;
const BACKENDS: Choices = { wasmgc, linear };

const isBackend = (name: string | null): name is Backend => Object.hasOwn(BACKENDS, name ?? "");

/** (#11021) The target chosen for the whole website, where it is one that runs here. */
function websiteChoice(): Backend {
  const { target } = t262ViewState.read();
  return isBackend(target) ? target : "wasmgc";
}

export function selectedBackend(): Choices[Backend] {
  const name = new URLSearchParams(location.search).get("backend");
  return BACKENDS[isBackend(name) ? name : websiteChoice()];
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
      url.searchParams.set("backend", name);
      history.replaceState(history.state, "", url);
      showSelected();
      onChange();
    });
    return { button, backend };
  });
  let shown = selectedBackend();
  const showSelected = (): void => {
    shown = selectedBackend();
    for (const { button, backend } of buttons)
      button.setAttribute("aria-pressed", String(backend === selectedBackend()));
  };
  showSelected();
  // Another tab can change the target of the website.
  t262ViewState.targets.onChange(() => {
    if (selectedBackend() === shown) return;
    showSelected();
    onChange();
  });
  node.replaceChildren(...buttons.map(({ button }) => button));
}
