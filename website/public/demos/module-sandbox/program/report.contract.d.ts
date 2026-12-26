// What the app accepts from report.js. No payment is over 1,000.
import { count } from "./payments.js";

/** @ensures result >= 0 && result <= count() * 1000 */
export function total(): number;
/** @ensures result >= 0 && result <= count() * 1000 */
export function hugeTotal(): number;
/** @ensures result >= 0 && result <= count() * 1000 */
export function wrongTotal(): number;

export function describe(order: { price: number }): string;
export function findNetwork(): boolean;
export function loopForever(): number;
export function readSettings(): void;
export function replacePush(): void;
