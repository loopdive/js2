// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10099) Each program runs in a worker of its own, which the page can end at any time. A shipped program has this too. */
import { type Order, Process } from "./process.js";

const process = new Process((report) => postMessage(report));
addEventListener("message", ({ data }: MessageEvent<Order>) => process.follow(data));
