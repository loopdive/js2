// The app's own module. No other file can name `accounts` or `amounts`: they get accessors.
const accounts = [];
const amounts = new Float64Array(10000);
let used = 0;

export function pay(account, amount) {
  accounts.push(account);
  amounts[used] = amount;
  used++;
}

export function count() {
  return used;
}
export function amountAt(index) {
  return amounts[index];
}
export function accountAt(index) {
  return accounts[index];
}
