// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9909) The shop: it checks out with three packages and shows what they asked for meanwhile. */
import { reachGrowth } from "../../../src/reach/reach-growth.js";
import { choice, pressesOf } from "../../public/shared/demo.js";
import { element } from "../../public/shared/element.js";
import { buildOf, LIMIT, Runner } from "./compiler.js";
import type { Asked } from "./door.js";
import { PackageCard, type Taken } from "./package-card.js";
import { PACKAGES, RATES, UPDATE, WAYS_OUT } from "./packages.js";

const PRICES = [60, 45, 25];
const CURRENCY = "USD";
const MODES = [
  { title: "js2 modules", isJavaScript: false },
  { title: "Ordinary JavaScript", isJavaScript: true },
];

const byId = (id: string): HTMLElement => document.getElementById(id)!;
const button = (id: string): HTMLButtonElement => byId(id) as HTMLButtonElement;

const cards = PACKAGES.map((each) => new PackageCard(each));
let isJavaScript = false;
/** Why a check-out ends early. */
const STOPPED = new Error("Stopped, because you changed something. Check out again.");

/** Ends the check-out that runs, with all of its packages. */
let running = new AbortController();
/** What the packages reached when the build stopped. */
let grownLists: readonly Taken["list"][] = [];

/** So many requests are shown: a package can ask in a loop. */
const MOST_ASKED = 50;

function showAsked({ shopPackage, mayLoad }: Taken, { what, granted }: Asked): void {
  const shown = byId("asked").childElementCount;
  if (shown === MOST_ASKED) byId("asked").append(element("li", { textContent: "and more" }));
  if (shown >= MOST_ASKED) return;
  const isWanted = mayLoad.some((address) => what === `fetch ${address}`);
  const verdict = !granted ? "refused by the page" : isWanted ? "allowed" : "asked for, and nothing holds it back";
  const className = isWanted ? "" : granted ? "bad" : "good";
  byId("asked").append(
    element("li", { className }, what, element("span", { textContent: `${shopPackage.name}: ${verdict}` })),
  );
}

/**
 * What calls a function of a package: in a module and worker of its own, or as JavaScript in a worker that all such
 * packages share.
 */
function callerFor(signal: AbortSignal, isJavaScript: boolean) {
  let shared: Runner | undefined;
  return async (taken: Taken, name: string, ...args: unknown[]): Promise<unknown> => {
    const { files, shopPackage, mayLoad } = taken;
    const { entry } = shopPackage;
    const asIs = isJavaScript && entry.endsWith(".js");
    const code = asIs ? files[entry]! : (await buildOf(files, entry)).binary;
    signal.throwIfAborted();
    const runner = asIs ? (shared ??= new Runner(signal)) : new Runner(signal);
    return runner.run({ code, call: name, args, mayLoad }, (asked) => showAsked(taken, asked));
  };
}

const money = (amount: unknown, currency = "EUR"): string =>
  Number(amount).toLocaleString("en-US", { style: "currency", currency });

function receiptLine(title: string, value: string, className = ""): void {
  byId("receipt").append(
    element(
      "tr",
      {},
      element("th", { scope: "row", textContent: title }),
      element("td", { className, textContent: value }),
    ),
  );
}

/** Adds the line that `work` answers, or why there is none. Answers `otherwise` then. */
async function line<Value>(
  signal: AbortSignal,
  title: string,
  work: Promise<unknown>,
  show: (value: Value) => string,
  otherwise: Value,
): Promise<Value> {
  try {
    const value = (await work) as Value;
    receiptLine(title, show(value));
    return value;
  } catch (error) {
    signal.throwIfAborted();
    receiptLine(title, (error as Error).message, "bad");
    return otherwise;
  }
}

function clearRun(): void {
  running.abort(STOPPED);
  running = new AbortController();
  byId("receipt").replaceChildren();
  byId("asked").replaceChildren();
  byId("stopped").hidden = true;
}

const checkOut = (status: HTMLElement): Promise<string> =>
  checkOutNow(status).catch((error: Error) => {
    if (error !== STOPPED) throw error;
    return error.message;
  });

async function checkOutNow(status: HTMLElement): Promise<string> {
  clearRun();
  const run = running;
  const { signal } = run;
  const mode = isJavaScript;
  const taken = (await Promise.all(cards.map((card) => card.take()))) as [Taken, Taken, Taken];
  signal.throwIfAborted();
  const lists = taken.map(({ list }) => list);
  const accepted = taken.map((each) => each.accepted);
  const grown = mode ? [] : reachGrowth(accepted, lists);
  if (grown.length > 0) {
    grownLists = lists;
    byId("growth").replaceChildren(
      ...grown.map(({ name, added }) => element("li", { textContent: `${name} now reaches ${added.join(", ")}` })),
    );
    byId("stopped").hidden = false;
    return "Nothing has run.";
  }
  status.textContent = "Compiling and running …";
  await runShop(taken, signal, callerFor(signal, mode));
  // The packages may still have requests under way.
  setTimeout(() => run.abort(), LIMIT);
  if (byId("asked").childElementCount === 0) byId("asked").append(element("li", { textContent: "nothing" }));
  return mode
    ? "Ran the two JavaScript packages as a page runs them. The Python package ran as a js2 module."
    : "Ran each package as a module of its own.";
}

async function runShop(
  [cardLabel, bulkDiscount, exchangeRates]: readonly [Taken, Taken, Taken],
  signal: AbortSignal,
  call: ReturnType<typeof callerFor>,
): Promise<void> {
  const subtotal = PRICES.reduce((sum, price) => sum + price, 0);
  receiptLine("Three items", money(subtotal));
  const discount = await line<number>(
    signal,
    "Discount",
    call(bulkDiscount, "discount", PRICES),
    (value) => money(-value),
    0,
  );
  const card = (byId("card") as HTMLInputElement).value;
  await line<string>(signal, "Paid with", call(cardLabel, "label", card), String, "");
  const rates = new URL(RATES, location.href).href;
  await line<number>(
    signal,
    "Total",
    call(exchangeRates, "convert", subtotal - discount, CURRENCY, rates),
    (value) => money(value, CURRENCY),
    0,
  );
}

async function main(): Promise<void> {
  const modes = choice(
    MODES,
    ({ title }: (typeof MODES)[number]) => title,
    (mode: (typeof MODES)[number]) => {
      ({ isJavaScript } = mode);
      clearRun();
    },
  );
  byId("modes").append(...modes.buttons);
  modes.press(0);
  byId("packages").append(...cards.map(({ node }) => node));
  byId("ways-out").append(
    ...WAYS_OUT.map(({ title, files }) =>
      element("button", {
        type: "button",
        textContent: title,
        onclick: () => {
          clearRun();
          cards[0]!.try(files);
        },
      }),
    ),
  );

  const status = byId("status");
  for (const [index, card] of cards.entries()) {
    status.textContent = `Compiling package ${index + 1} of ${cards.length} …`;
    await card.build();
  }
  status.textContent = "Ready. Check out once, then install the updates and check out again.";
  const onPress = pressesOf(button("check-out"), button("accept"));
  onPress(button("check-out"), status, () => checkOut(status));
  onPress(button("accept"), status, async () => {
    for (const [index, list] of grownLists.entries()) cards[index]!.accept(list);
    return checkOut(status);
  });
  button("update").addEventListener("click", () => {
    clearRun();
    for (const card of cards) card.install(UPDATE);
  });
  button("reset").addEventListener("click", () => {
    clearRun();
    for (const card of cards) card.reset();
  });
  button("update").disabled = button("reset").disabled = false;
}

main().catch((error: Error) => {
  byId("status").textContent = error.message;
});
