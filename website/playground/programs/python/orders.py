"""What a shop sold: a program without type annotations."""
from dataclasses import dataclass


@dataclass
class Order:
    customer: str
    item: str
    price: float
    count: int = 1

    @property
    def total(self):
        return self.price * self.count


def read(line):
    customer, item, price, *rest = line.split()
    return Order(customer, item, float(price), *[int(count) for count in rest])


LINES = """
ada tea 4.5 2
grace coffee 7.25
ada cake 3.0 4
linus tea 4.5
grace cake 3.0
"""

orders = [read(line) for line in LINES.strip().split("\n")]

by_customer = {}
for order in orders:
    if order.customer not in by_customer:
        by_customer[order.customer] = []
    by_customer[order.customer].append(order)

for customer in sorted(by_customer):
    bought = by_customer[customer]
    items = ", ".join(f"{order.count} {order.item}" for order in bought)
    print(f"{customer:<8}{sum(order.total for order in bought):>8.2f}  {items}")

best = max(orders, key=lambda order: order.total)
print("Largest:", best)
