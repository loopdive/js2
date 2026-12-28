import { questionFor, readAnswer, repairFor } from "./assistant.js";
import { Engine } from "./engine.js";
import { LiveGame } from "./live.js";
import { Tones } from "./tones.js";

const TEXTS = import.meta.glob("./{pieces,changes}/*.ts", { query: "?raw", import: "default", eager: true });
/** The first pieces, compiled beforehand with js2's optimizer (scripts/drowned-gate/build.mts). */
const BUILDS = import.meta.glob("./builds/*.wasm", { query: "?url", import: "default", eager: true });

const $ = (id) => document.getElementById(id);
const FIRST = ["weather", "ruins", "gate", "lights", "ship", "camera"];
/** Written beforehand; js2 compiles them here, at the moment they are asked for. `as` is the piece they become. */
const PREPARED = [
  {
    file: "dinosaur",
    as: "dinosaur",
    label: "Show a dinosaur",
    say: "A dinosaur wades through the temple. It follows you, watches you and roars.",
  },
  { file: "storm", as: "weather", label: "A storm at night", say: "Night falls and a storm comes up." },
  {
    file: "leviathan",
    as: "leviathan",
    label: "Wake something in the deep",
    say: "Something large leaves the sea and swims between the columns.",
  },
  { file: "hunters", as: "hunters", label: "Drones that hunt me", say: "Drones come for you. Fire with F or a click." },
  {
    file: "weightless",
    as: "ruins",
    label: "Take away the ruins' weight",
    say: "The stones lose their weight and rise out of the sea.",
  },
  {
    file: "manta",
    as: "ship",
    label: "Turn the ship into a manta ray",
    say: "The ship is a manta ray now, and goes on from the same place at the same speed.",
  },
  { file: "lagoon", as: "weather", label: "A clear morning", say: "The sky clears over a turquoise lagoon." },
];

const canvas = $("view");
const tones = new Tones();
const texts = Object.fromEntries(
  Object.entries(TEXTS).map(([path, text]) => [path.slice(path.lastIndexOf("/") + 1, -3), text]),
);
const earlier = [];
let engine, live;

function log(text, isBad = false) {
  $("log").textContent = text;
  $("log").classList.toggle("bad", isBad);
}
const kb = (bytes) => `${Math.round(bytes / 1000)} kB`;

// ---- Controls

const held = new Set();
const KEYS = {
  ArrowLeft: "left",
  a: "left",
  ArrowRight: "right",
  d: "right",
  ArrowUp: "ahead",
  w: "ahead",
  ArrowDown: "back",
  s: "back",
  " ": "boost",
  Shift: "boost",
  f: "fire",
};
const keyOf = ({ key }) => KEYS[key] ?? KEYS[key.toLowerCase()];
const isTyping = ({ target }) => /^(INPUT|TEXTAREA)$/.test(target.tagName);
let hands = -99;
let finger;
let flown = 0;

addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey) return;
  if (event.key === "Escape") (document.body.classList.remove("bare"), event.target.blur?.());
  if (isTyping(event)) return;
  if (event.key.toLowerCase() === "h") return void document.body.classList.toggle("bare");
  if (event.key === "/" || (event.key === "Enter" && event.target === canvas))
    return (event.preventDefault(), $("wish").focus());
  const key = keyOf(event);
  if (!key || (key === "boost" && event.target.tagName === "BUTTON")) return;
  held.add(key);
  hands = performance.now();
  event.preventDefault();
});
addEventListener("keyup", (event) => held.delete(keyOf(event)));
addEventListener("blur", () => held.clear());
canvas.addEventListener("pointerdown", (event) => {
  canvas.focus();
  canvas.setPointerCapture(event.pointerId);
  finger = { x: event.clientX, y: event.clientY, dx: 0, dy: 0, isTouch: event.pointerType !== "mouse" };
});
canvas.addEventListener(
  "pointermove",
  (event) => finger && Object.assign(finger, { dx: event.clientX - finger.x, dy: event.clientY - finger.y }),
);
for (const name of ["pointerup", "pointercancel"]) canvas.addEventListener(name, () => (finger = undefined));

function input() {
  const has = (name) => (held.has(name) ? 1 : 0);
  let [steer, thrust, boost, fire] = [
    has("right") - has("left"),
    has("ahead") - has("back"),
    has("boost"),
    has("fire"),
  ];
  if (finger?.isTouch) {
    steer = Math.max(-1, Math.min(1, finger.dx / 70));
    thrust = 1;
    boost = finger.dy < -90 ? 1 : 0;
    fire = 1;
  } else if (finger) fire = 1;
  const now = performance.now();
  if (steer || thrust || boost || fire) {
    hands = now;
    flown++;
    if (flown === 240) $("keys").classList.add("gone");
  }
  return { steer, thrust, boost, fire, look: 0, lift: 0, hands: now - hands < 6000 ? 1 : 0 };
}

// ---- Drawing

let speed = 16.7;
let isBusy = false;
let last;
let slow = 0;
let shown = 0;
let costs = {};

function fit() {
  // More than about 4 million pixels are no longer seen, only paid for.
  const by = Math.min(devicePixelRatio || 1, 2, Math.sqrt(4.2e6 / (innerWidth * innerHeight)));
  canvas.width = Math.round(innerWidth * by);
  canvas.height = Math.round(innerHeight * by);
}

/** Fewer pixels when the graphics card can't keep up: a smooth picture matters more than a sharp one. */
function keepUp(gap) {
  if (gap > 250 || document.hidden) return;
  speed += (gap - speed) * 0.05;
  slow = gap > 21 ? slow + 1 : Math.max(0, slow - 0.6);
  if (slow > 25 && engine.scale > 0.4) {
    engine.scale *= 0.84;
    slow = 0;
  }
}

function hear(lines) {
  for (const line of lines) {
    const [what, ...rest] = line.split("|");
    if (what === "goal") $("goal").textContent = rest.join("|");
    else if (what === "say") log(rest.join("|"));
    else if (what === "sound") tones.play(+rest[0], +rest[1], +rest[2], rest[3]);
  }
}

async function tick(now) {
  requestAnimationFrame(tick);
  if (isBusy || live.isSwapping) return;
  isBusy = true;
  const gap = last === undefined ? 16.7 : now - last;
  last = now;
  try {
    const dt = Math.min(gap / 1000, 0.05);
    const frame = await live.frame(dt, input());
    if (frame) {
      engine.render(
        frame.scene,
        (name, otherwise) => frame.world[name] ?? otherwise,
        frame.world.time ?? now / 1000,
        dt,
      );
      hear(frame.said);
      // The middle of the picture lies in the middle of what the controls leave free.
      const covered = document.body.classList.contains("bare") ? 0 : $("ask").getBoundingClientRect().height + 60;
      engine.lift += ((covered / innerHeight) * 0.9 - engine.lift) * 0.05;
      tones.follow(frame.world);
      for (const [id, cost] of Object.entries(frame.costs)) costs[id] = (costs[id] ?? cost) * 0.95 + cost * 0.05;
      keepUp(gap);
      shown++;
      if (shown === 3) $("curtain").classList.add("gone");
      if (shown % 90 === 0) live.save();
      if (shown % 30 === 0) showSpeed();
    }
  } finally {
    isBusy = false;
  }
}

// ---- Pieces

function showSpeed() {
  if ($("pieces").hidden) return;
  const all = Object.keys(costs)
    .filter((id) => live.pieces.has(id))
    .reduce((sum, id) => sum + costs[id], 0);
  $("speed").textContent =
    `${Math.round(1000 / speed)} pictures per second at ${engine.main?.w} by ${engine.main?.h}. All pieces together take ${all.toFixed(1)} ms of each.`;
  for (const small of $("list").querySelectorAll("small")) {
    const { size, time, isStored } = live.pieces.get(small.dataset.id) ?? {};
    if (size)
      small.textContent = `${kb(size)}, ${(costs[small.dataset.id] ?? 0).toFixed(2)} ms a frame${isStored ? "" : `, compiled here in ${(time / 1000).toFixed(1)} s`}`;
  }
}

function showPieces() {
  $("undo").disabled = live.past.length === 0;
  $("list").replaceChildren(
    ...live
      .order()
      .filter((id) => live.pieces.has(id))
      .map((id) => {
        const row = document.createElement("li");
        const name = document.createElement("div");
        const title = Object.assign(document.createElement("b"), { textContent: id });
        const small = document.createElement("small");
        small.dataset.id = id;
        name.append(title, small);
        const code = Object.assign(document.createElement("button"), {
          textContent: "Code",
          onclick: () => (
            ($("pieces").hidden = true),
            showCode(id, live.pieces.get(id).text, "Change it and swap it in")
          ),
        });
        const away = Object.assign(document.createElement("button"), {
          textContent: "Take out",
          hidden: FIRST.includes(id),
          onclick: () => change({ [id]: null }),
        });
        row.append(name, code, away);
        return row;
      }),
  );
  showSpeed();
}

function showCode(id, text, note) {
  const box = $("code-text");
  const isAtEnd = box.scrollTop + box.clientHeight > box.scrollHeight - 40;
  $("code").hidden = false;
  $("code").dataset.id = id;
  $("code-name").textContent = id;
  $("code-note").textContent = note;
  $("code-status").textContent = "";
  $("code-repair").hidden = true;
  box.value = text;
  return isAtEnd;
}

function outcome(done, say = "") {
  const parts = done.map(({ id, time, size, kept, all, isRemoved }) => {
    if (isRemoved) return `${id} is gone`;
    const keeps = kept.length
      ? `; it kept ${kept.length === all.length ? "all its values" : kept.slice(0, 5).join(", ")}`
      : "";
    return `js2 compiled ${id} in ${(time / 1000).toFixed(1)} s (${kb(size)})${keeps}`;
  });
  return [say, parts.length ? `${parts.join(". ")}. The game never stopped.` : ""].filter(Boolean).join(" ");
}

async function change(changes, say) {
  const result = await live.change(changes);
  if (result.errors) log(result.errors[0], true);
  else log(outcome(result.done, say));
  showPieces();
  return result;
}

let isWorking = false;
function setWorking(now) {
  isWorking = now;
  for (const button of [$("code-run"), ...$("ideas").querySelectorAll("button")]) button.disabled = now;
}

/** Shows the code for a while, unless somebody works on it. */
function closeCodeLater(text) {
  const box = $("code-text");
  setTimeout(() => box.value === text && document.activeElement !== box && ($("code").hidden = true), 5000);
}

async function prepared({ file, as, say }) {
  if (isWorking) return;
  setWorking(true);
  const text = texts[file];
  showCode(as, text, "Written beforehand, compiled now");
  $("code-text").scrollTop = 0;
  log("js2 compiles it. Keep flying.");
  const result = await change({ [as]: text }, say);
  if (!result.errors) earlier.push(say);
  closeCodeLater(text);
  setWorking(false);
  canvas.focus();
}

// ---- With an AI assistant: this page has none of its own, so its question and answer go through the clipboard.

const ANSWER = "answer";
let wish = "";

async function copy(text, note) {
  try {
    await navigator.clipboard.writeText(text);
    log(note);
  } catch {
    log("The browser did not let the page copy. Select the text and copy it yourself.", true);
    $("code-text").value = text;
    $("code-text").select();
  }
}

$("ask").onsubmit = async (event) => {
  event.preventDefault();
  wish = $("wish").value.trim();
  if (!wish) return $("wish").focus();
  await live.save();
  showCode(ANSWER, "", "Paste the whole answer here");
  $("pieces").hidden = true;
  const question = questionFor({ pieces: live.pieces, states: live.states, example: texts.leviathan, earlier, wish });
  await copy(question, "Copied. Paste it into any AI assistant. It writes the code; paste its whole answer above.");
};

async function pasted(text) {
  const { say, pieces } = readAnswer(text);
  if (Object.keys(pieces).length === 0)
    return { errors: ["There is no piece in this answer. A piece starts with a line like: === dragon"] };
  const result = await change(pieces, say);
  $("code-repair").hidden = !result.errors;
  if (result.errors)
    $("code-repair").onclick = () => copy(repairFor(result.errors), "Copied. Paste it into the same conversation.");
  else {
    earlier.push(wish);
    $("wish").value = "";
    closeCodeLater(text);
  }
  return result;
}

$("sound").onclick = () => $("sound").setAttribute("aria-pressed", tones.toggle());
$("hide").onclick = () => (document.body.classList.add("bare"), canvas.focus(), log(""));
canvas.addEventListener("dblclick", () => document.body.classList.remove("bare"));
$("pieces-open").onclick = () => (($("code").hidden = true), ($("pieces").hidden = !$("pieces").hidden), showPieces());
$("pieces-close").onclick = () => ($("pieces").hidden = true);
$("code-close").onclick = () => ($("code").hidden = true);
$("undo").onclick = async () => {
  const result = await live.undo();
  if (result?.done) log(`Took back the last change to ${result.ids.join(" and ")}.`);
  showPieces();
};
$("again").onclick = async () => {
  const changes = Object.fromEntries(
    [...live.pieces.keys()].filter((id) => !FIRST.includes(id)).map((id) => [id, null]),
  );
  for (const id of FIRST) if (live.pieces.get(id)?.text !== texts[id]) changes[id] = texts[id];
  if (Object.keys(changes).length) await change(changes, "The game is as it was at the start.");
  live.past.length = 0;
  earlier.length = 0;
  showPieces();
};
$("code-run").onclick = async () => {
  if (isWorking) return;
  setWorking(true);
  const { id } = $("code").dataset;
  const text = $("code-text").value;
  $("code-status").textContent = "js2 compiles it";
  const result = await (id === ANSWER ? pasted(text) : change({ [id]: text }));
  $("code-status").textContent = result.errors ? result.errors.join("\n") : "Swapped in";
  setWorking(false);
};
$("code-text").addEventListener(
  "keydown",
  (event) => event.key === "Enter" && (event.ctrlKey || event.metaKey) && $("code-run").click(),
);

// ---- Start

async function start() {
  const ready = {};
  await Promise.all(
    FIRST.map(async (id) => {
      const bytes = await (await fetch(BUILDS[`./builds/${id}.wasm`])).arrayBuffer();
      ready[texts[id]] = { module: await WebAssembly.compile(bytes), size: bytes.byteLength, time: 0, isStored: true };
      $("load").value += 10;
    }),
  );
  live = new LiveGame(ready, {
    failed: (id, message) => (
      log(`${id || "The game"} was stopped: ${message}. The rest goes on.`, true),
      showPieces()
    ),
  });
  $("curtain").querySelector("p").textContent = "The graphics card gets ready";
  $("load").value = 75;
  await new Promise((done) => setTimeout(done, 30));
  fit();
  engine = new Engine(canvas);
  addEventListener("resize", fit);
  const first = await live.change(Object.fromEntries(FIRST.map((id) => [id, texts[id]])), { isUndo: true });
  if (first.errors) throw new Error(first.errors[0]);
  $("load").value = 100;
  requestAnimationFrame(tick);
  showPieces();
  canvas.focus({ preventScroll: true });
  // The compiler gets faster with use; this first run warms it up, and its result is thrown away.
  live.compiler.ask({ piece: texts.weather }).then(() => (document.body.dataset.warm = "yes"));
}

$("ideas").append(
  ...PREPARED.map((entry) =>
    Object.assign(document.createElement("button"), { textContent: entry.label, onclick: () => prepared(entry) }),
  ),
);
start().catch((error) => {
  $("curtain").classList.remove("gone");
  $("curtain").querySelector("p").textContent = `The scene can't start. ${error.message}`;
  $("load").hidden = true;
});
