import { groups } from "./groups.ts";

export function format(cents: number): string {
  return `${groups(Math.floor(cents / 100))}.${String(cents % 100).padStart(2, "0")} EUR`;
}
