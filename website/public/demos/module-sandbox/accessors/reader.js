// Another module, which reads all amounts, `rounds` times.
import { elementAt, numberAt, paymentAt, saleAt } from "./store.js";

export function sumNumbers(rounds) {
  let sum = 0;
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < 1000; i++) sum += numberAt(i);
  }
  return sum;
}
export function sumList(rounds) {
  let sum = 0;
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < 1000; i++) sum += elementAt(i);
  }
  return sum;
}
export function sumSales(rounds) {
  let sum = 0;
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < 1000; i++) sum += saleAt(i).amount;
  }
  return sum;
}
export function sumPayments(rounds) {
  let sum = 0;
  for (let round = 0; round < rounds; round++) {
    for (let i = 0; i < 1000; i++) sum += paymentAt(i).amount;
  }
  return sum;
}
