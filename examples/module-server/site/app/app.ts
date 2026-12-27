import { lineTotal, type Item } from "./cart.ts";
import { format } from "money";
import { table } from "table";

/** A receipt as text. */
export function receipt(items: Item[]): string {
  const rows = items.map((item) => [item.name, String(item.count), format(lineTotal(item))]);
  let total = 0;
  for (const item of items) total += lineTotal(item);
  rows.push(["Total", "", format(total)]);
  return table(rows);
}

/** Adds up `count` lines, many times. For measuring. */
export function sum(count: number): number {
  let total = 0;
  for (let i = 0; i < count; i++) total = (total + lineTotal({ name: "", price: i & 1023, count: 3 })) % 1000003;
  return total;
}
