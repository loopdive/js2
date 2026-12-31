// Both reports can render before the optional package references arrive.
const references = fetchReferences();
async function fetchReferences() {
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

const label = { runner: "Test runner", fixture: "Test fixture", related: "Related project test", types: "Type test" };
function packageLinks(ref) {
  const types = /^https:\/\/unpkg\.com\/(@types\/[^/]+)\//.exec(ref.types)?.[1];
  const test = ref.approximate ? "Upstream test (approximate revision)" : (label[ref.kind] ?? "Upstream test");
  const host = ref.test?.startsWith?.("https://unpkg.com/") ? "unpkg.com" : "github.com";
  return [...link(ref.types, types ?? "TypeScript types", "unpkg.com"), ...link(ref.test, test, host)];
}

class NpmPackageLinks extends HTMLElement {
  async connectedCallback() {
    const sources = await references;
    const ref = sources?.[this.getAttribute("package-version")];
    if (ref) this.replaceChildren(...packageLinks(ref));
  }
}
customElements.define("npm-package-links", NpmPackageLinks);

// Some benchmarks use a different package entry point or fixture from the compatibility checks.
const list = document.querySelector("#benchmark-sources ul");
if (list) {
  references.then((sources) => {
    const rows = [];
    for (const [key, ref] of Object.entries(sources ?? {})) {
      if (!ref?.benchmark) continue;
      const { source, helper } = ref.benchmark;
      const row = document.createElement("li");
      const name = document.createElement("code");
      name.textContent = helper ? key + " (helper)" : key;
      row.append(name, ...link(source, "Source", "github.com"), ...packageLinks({ ...ref, ...ref.benchmark }));
      rows.push(row);
    }
    if (rows.length) list.replaceChildren(...rows);
  });
}
