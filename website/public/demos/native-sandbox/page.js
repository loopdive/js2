import { load } from "../../shared/demo.js";
import { highlighted } from "../../shared/highlight.js";
import { probe } from "./run.js";

const byId = (id) => document.getElementById(id);
const switches = ["env", "read", "write"].map(byId);
const paths = document.querySelectorAll(".paths path");
const input = byId("input");
const output = byId("stdout");
const status = byId("status");
const file = byId("file");
let runs = 0;

function failed(error) {
  status.textContent = "Could not run probe.wasm";
  output.textContent = error.message;
  file.textContent = "Unavailable";
}

function run(module) {
  const permissions = switches.map((control) => control.checked);
  paths.forEach((path, i) => path.classList.toggle("on", permissions[i]));
  byId("allow").setAttribute("aria-pressed", permissions.every(Boolean));
  byId("deny").setAttribute("aria-pressed", !permissions.some(Boolean));
  try {
    const [env, read, write] = permissions;
    const { stdout, written } = probe(module, { env, read, write, input: input.value });
    status.textContent = `Run ${String(++runs).padStart(2, "0")} · exit 0`;
    const lines = stdout
      .trimEnd()
      .split("\n")
      .map((line, i) => {
        const row = document.createElement("span");
        row.textContent = line + "\n";
        if (i > 0) row.className = permissions[i - 1] ? "allowed" : "blocked";
        return row;
      });
    output.replaceChildren(...lines);
    file.textContent = written ?? "Not created";
    file.classList.toggle("allowed", written !== null);
  } catch (error) {
    failed(error);
  }
}

async function start() {
  const module = await WebAssembly.compile(await (await load("./probe.wasm")).arrayBuffer());
  const rerun = () => run(module);
  for (const id of ["deny", "allow"]) {
    byId(id).onclick = () => {
      for (const control of switches) control.checked = id === "allow";
      rerun();
    };
  }
  byId("run").onclick = rerun;
  for (const control of switches) control.onchange = rerun;
  input.oninput = rerun;
  for (const control of document.querySelectorAll(".workbench [disabled]")) control.disabled = false;
  rerun();
}

start().catch(failed);
load("./probe.js")
  .then((response) => response.text())
  .then((text) => byId("code").replaceChildren(...highlighted(text, "js")))
  .catch((error) => {
    byId("code").textContent = error.message;
  });
