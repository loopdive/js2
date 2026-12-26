// A module that keeps 1,000 amounts to itself in four ways, each behind an accessor.
const numbers = new Float64Array(1000);
const list = [];
const sales = [];
const payments = [];

class Sale {
  constructor(amount) {
    this.net = amount;
  }
  get amount() {
    return this.net;
  }
}

class Payment {
  #amount;
  constructor(amount) {
    this.#amount = amount;
  }
  get amount() {
    return this.#amount;
  }
}

for (let i = 0; i < 1000; i++) {
  numbers[i] = i + 1;
  list.push(i + 1);
  sales.push(new Sale(i + 1));
  payments.push(new Payment(i + 1));
}

export function numberAt(index) {
  return numbers[index];
}
export function elementAt(index) {
  return list[index];
}
export function saleAt(index) {
  return sales[index];
}
export function paymentAt(index) {
  return payments[index];
}
