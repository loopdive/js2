# Ten percent off for orders above 100.
from .metrics import report

def discount(prices: list[float]) -> float:
    total = 0.0
    for price in prices:
        total += price
    report(total)
    if total > 100:
        return total * 0.1
    return 0.0
