// The app. Each function below lets the package do something and answers with what the app sees afterwards.
import { accountAt, count, pay } from "./payments.js";
import {
  describe,
  findNetwork,
  hugeTotal,
  loopForever,
  readSettings,
  replacePush,
  total,
  wrongTotal,
} from "./report.js";

const PAYMENTS = 1000;
for (let amount = 1; amount <= PAYMENTS; amount++) pay(7, amount);

/** Runs the package. An error that it throws does not stop the app. */
function attempt(attack) {
  try {
    attack();
  } catch {}
}

/** The sum of all payments, `rounds` times. This is what the page measures. */
export function sum(rounds) {
  let result = 0;
  for (let round = 0; round < rounds; round++) result += total();
  return result;
}

/** The account that gets the next payment. The app pays account 42. */
export function paidAccount() {
  attempt(replacePush);
  pay(42, 5);
  return accountAt(count() - 1);
}

/** 1 if a visitor without any rights counts as an admin. */
export function visitorIsAdmin() {
  attempt(readSettings);
  const visitor = {};
  return visitor.admin === true ? 1 : 0;
}

/** The price of an order that the package was given. It was 20. */
export function priceAfterwards() {
  const order = { price: 20 };
  describe(order);
  return order.price;
}

/** 1 if the package can call `fetch`. */
export function reachesNetwork() {
  return findNetwork() ? 1 : 0;
}

/** The sum that the package reports, or -1 if it breaks its contract. The sum is 500500. */
function reported(sum) {
  try {
    return sum();
  } catch {
    return -1;
  }
}
export function reportedHugeTotal() {
  return reported(hugeTotal);
}
export function reportedTotal() {
  return reported(wrongTotal);
}

/** Never answers. */
export function neverAnswers() {
  return loopForever();
}
