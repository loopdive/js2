// The packages of index.json (scripts/package-modules/build.mts): to run here, and to download. What runs here is the
// file that a visitor downloads.

import { element } from "./element.js";
import { performanceSection } from "./performance.js";
import { typeShares } from "./type-shares.js";

const kilobytes = (bytes) => `${Math.round(bytes / 1000).toLocaleString("en-US")} kB`;
const asText = (value) => (typeof value === "string" ? value : (JSON.stringify(value, null, 2) ?? "undefined"));

/** The text of a field as an argument: of the kind that the example has there. */
function argument(text, example, name) {
  if (typeof example === "string") return text;
  if (text.trim() === "") return undefined;
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${name} is not JSON: ${error.message}`);
  }
}

function runner(pkg, { name, parameters, example }) {
  const fields = parameters.map((parameter, index) => {
    const value = index < example.length ? asText(example[index]) : "";
    const lines = Math.min(10, value.split("\n").length);
    return element("textarea", { name: parameter, rows: lines, spellcheck: false, value });
  });
  const run = element("button", { type: "submit", className: "run", textContent: "Run" });
  const time = element("span", { className: "facts" });
  const output = element("pre", { hidden: true });
  const labels = fields.map((field) => element("label", {}, field.name, field));
  const form = element("form", {}, ...labels, element("div", { className: "actions" }, run, time), output);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    run.disabled = true;
    time.textContent = "Loading the module …";
    let failed = false;
    try {
      const functions = await import(`./${pkg.name}.mjs`);
      const args = fields.map((field, index) => argument(field.value, example[index], field.name));
      while (args.length > 0 && args.at(-1) === undefined) args.pop();
      const started = performance.now();
      const result = functions[name](...args);
      time.textContent = `${(performance.now() - started).toFixed(1)} ms in WebAssembly`;
      output.textContent = asText(result);
    } catch (error) {
      failed = true;
      time.textContent = "";
      output.textContent = String(error);
    }
    output.className = failed ? "error" : "";
    output.hidden = false;
    run.disabled = false;
  });
  return form;
}

function functionTabs(pkg) {
  const panel = element("div");
  const buttons = pkg.functions.map((fn) => {
    const button = element("button", { type: "button", textContent: fn.name });
    button.addEventListener("click", () => {
      for (const other of buttons) other.setAttribute("aria-pressed", String(other === button));
      panel.replaceChildren(runner(pkg, fn));
    });
    return button;
  });
  buttons[0].click();
  return [element("div", { className: "actions" }, ...buttons), panel];
}

function download(file) {
  return element("a", { className: "download", href: `./${file}`, download: file, textContent: `Download ${file}` });
}

function usage(pkg) {
  const [{ name, example }] = pkg.functions;
  const base = new URL("./", location.href).href;
  const args = example.map((value) => JSON.stringify(value)).join(", ");
  return `curl -O ${base}${pkg.name}.wasm -O ${base}${pkg.name}.mjs

cat > try.mjs <<'EOF'
import { ${name} } from "./${pkg.name}.mjs";
console.log(${name}(${args}));
EOF

node try.mjs`;
}

async function reportSections({ name }) {
  const response = await fetch(`./${name}.performance.json`);
  if (!response.ok) throw new Error(`The report failed to load: HTTP ${response.status}`);
  const report = await response.json();
  return [
    element("h3", { textContent: "How many types are proven" }),
    typeShares(report),
    element("h3", { textContent: "Where its time goes" }),
    performanceSection(report),
  ];
}

function reported(pkg) {
  const section = element("div", { textContent: "Loading the report …" });
  reportSections(pkg).then(
    (content) => section.replaceChildren(...content),
    (error) => section.replaceChildren(String(error)),
  );
  return section;
}

function details(pkg) {
  const npm = element("a", {
    href: `https://www.npmjs.com/package/${pkg.name}/v/${pkg.version}`,
    textContent: `${pkg.name} ${pkg.version}`,
  });
  const size = `${kilobytes(pkg.bytes)}, ${kilobytes(pkg.gzipBytes)} compressed`;
  return [
    element("h2", { textContent: pkg.name }),
    element("p", { className: "facts" }, npm, ` · ${pkg.about} · ${size} · ${pkg.license} · compiled ${pkg.built}`),
    element("h3", { textContent: "Run it here" }),
    ...functionTabs(pkg),
    reported(pkg),
    element("h3", { textContent: "Download it" }),
    element("div", { className: "actions" }, download(`${pkg.name}.wasm`), download(`${pkg.name}.mjs`)),
    element("h3", { textContent: "Use it in Node" }),
    element("pre", { textContent: usage(pkg) }),
  ];
}

async function main() {
  const article = document.querySelector("#package");
  const response = await fetch("./index.json");
  if (!response.ok) {
    article.textContent = `The packages failed to load: HTTP ${response.status}`;
    return;
  }
  const { packages } = await response.json();
  const links = packages.map((pkg) =>
    element("a", { href: `#${pkg.name}` }, element("strong", {}, pkg.name), element("span", {}, pkg.about)),
  );
  document.querySelector("#packages").append(...links);
  const show = () => {
    const chosen = Math.max(
      0,
      packages.findIndex(({ name }) => `#${name}` === location.hash),
    );
    links.forEach((link, index) => link.toggleAttribute("aria-current", index === chosen));
    article.replaceChildren(...details(packages[chosen]));
  };
  addEventListener("hashchange", show);
  show();
}

await main();
