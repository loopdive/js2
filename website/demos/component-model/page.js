// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import "../../components/site-nav.js";
import { choice } from "../../public/shared/demo.js";
import { highlighted } from "../../public/shared/highlight.js";
import { WASIShim } from "@bytecodealliance/preview2-shim/instantiation";
import { streams } from "@bytecodealliance/preview2-shim/io";
import { core, latest, download, instantiate, wit } from "virtual:wasi-pixel";
import source from "./pixel.ts?raw";

const code = document.querySelector("#code");
const canvas = document.querySelector("canvas");
const stdout = document.querySelector("#stdout");
const input = document.querySelector("#name");
const status = document.querySelector("#status");
const error = document.querySelector("#error");
const save = document.querySelector("#save");
const run = document.querySelector("#run");

const formats = {
  preview1: [core, "pixel-p1.wasm"],
  preview2: [download, "pixel.wasm"],
  preview3: [latest, "pixel-p3.wasm"],
};
const format = document.querySelector("select");
const downloadLink = document.querySelector(".download");
let renderedName = input.value;
function selectFormat() {
  const [url, file] = formats[format.value];
  downloadLink.href = url;
  downloadLink.download = file;
  // Quote a single shell argument, including any embedded apostrophes.
  const quoted = "'" + renderedName.replaceAll("'", "'\\''") + "'";
  document.querySelector("#command").textContent = "wasmtime run " + file + " " + quoted;
}
format.onchange = selectFormat;
selectFormat();

function switcher(selector, items, select) {
  const { buttons, press } = choice(items, (item) => item, select);
  document.querySelector(selector).append(...buttons);
  press(0);
}

switcher("#files", ["pixel.ts", "world.wit"], (file) => {
  code.replaceChildren(...(file === "pixel.ts" ? highlighted(source, "ts") : [wit]));
  code.scrollTo(0, 0);
});
switcher("#views", ["Pixels", "stdout"], (view) => {
  canvas.hidden = view !== "Pixels";
  stdout.hidden = !canvas.hidden;
});

const notice = document.querySelector("#notice");
document.querySelector("#copy").onclick = async () => {
  try {
    await navigator.clipboard.writeText(code.textContent);
    notice.textContent = "Copied";
  } catch {
    notice.textContent = "Copy unavailable";
  }
  setTimeout(() => (notice.textContent = ""), 2000);
};

// Each run gets a new WASI environment and its own output stream.
async function execute(argument) {
  const imports = new WASIShim({
    sandbox: { args: ["pixel.wasm", argument], env: {}, preopens: {} },
  }).getImportObject();
  const decoder = new TextDecoder();
  let output = "";
  const stream = new streams.OutputStream({
    write(bytes) {
      output += decoder.decode(bytes, { stream: true });
    },
  });
  imports["wasi:cli/stdout"] = { getStdout: () => stream };
  const instance = await instantiate(null, imports);
  instance.run.run();
  return output + decoder.decode();
}

const colors = { ".": "#0d1828", "+": "#4c6cf5", "#": "#28c6dc", "@": "#a3f8e6" };
function draw(output) {
  const rows = output.trimEnd().split("\n");
  if (rows.length !== 11 || !rows.every((row) => /^[.+#@]{11}$/.test(row))) throw new Error("Unexpected WASI output");
  const ctx = canvas.getContext("2d");
  const size = canvas.width / rows.length;
  rows.forEach((row, y) => {
    [...row].forEach((pixel, x) => {
      ctx.fillStyle = colors[pixel];
      ctx.fillRect(x * size, y * size, size, size);
    });
  });
}

async function render() {
  const argument = input.value;
  run.disabled = save.disabled = true;
  error.textContent = "";
  status.textContent = "Running…";
  try {
    const output = await execute(argument);
    draw(output);
    stdout.textContent = output;
    renderedName = argument;
    selectFormat();
    canvas.setAttribute("aria-label", "Pixel art for " + argument);
    status.textContent = "Rendered “" + argument + "”";
    save.disabled = false;
  } catch (e) {
    canvas.getContext("2d").clearRect(0, 0, canvas.width, canvas.height);
    stdout.textContent = "";
    error.textContent = "Cannot run this component. " + e.message;
    status.textContent = "Run failed";
  } finally {
    run.disabled = false;
  }
}

document.querySelector("form").onsubmit = (event) => {
  event.preventDefault();
  if (!run.disabled) render();
};
save.onclick = () => {
  const link = document.createElement("a");
  link.download = "pixel.png";
  link.href = canvas.toDataURL();
  link.click();
};
render();
