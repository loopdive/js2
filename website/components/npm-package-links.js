// Both reports can render before the optional package references arrive.
let references;
async function loadReferences() {
  try {
    const response = await fetch("./npm-package-links.json");
    if (response.ok) return await response.json();
  } catch {
    return;
  }
}

function link(url, label, host) {
  if (typeof url !== "string" || !url.startsWith(`https://${host}/`)) return [];
  const a = document.createElement("a");
  a.className = "source-link";
  a.href = url;
  a.textContent = label;
  a.target = "_blank";
  a.rel = "noopener";
  return [a];
}

const label = { example: "Upstream example", related: "Related project test", types: "Type test" };
class NpmPackageLinks extends HTMLElement {
  async connectedCallback() {
    const sources = await (references ??= loadReferences());
    const ref = sources?.[this.getAttribute("package-version")];
    if (!ref) return;
    const types = /^https:\/\/unpkg\.com\/(@types\/[^/]+)\//.exec(ref.types)?.[1];
    const test = ref.approximate ? "Upstream test (approximate revision)" : (label[ref.kind] ?? "Upstream test");
    const host = ref.test?.startsWith?.("https://unpkg.com/") ? "unpkg.com" : "github.com";
    this.replaceChildren(...link(ref.types, types ?? "TypeScript types", "unpkg.com"), ...link(ref.test, test, host));
  }
}
customElements.define("npm-package-links", NpmPackageLinks);
