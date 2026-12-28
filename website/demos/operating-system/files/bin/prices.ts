// TypeScript that uses a JavaScript and a Python module: prices home/prices.csv
import { read } from "system";
import { rows } from "../lib/table.js";
import { mean, total } from "../lib/stats.py";

export function main(args: string[]): string {
  const items = rows(read(args[0] ?? "home/prices.csv"));
  const prices = items.map((item) => Number(item.price));
  return `${items.length} items, ${total(prices).toFixed(2)} in all, ${mean(prices).toFixed(2)} on average\n`;
}
