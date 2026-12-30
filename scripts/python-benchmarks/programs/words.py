TEXT = """the quick brown fox jumps over the lazy dog while the small red hen
sits on the old stone wall and counts the clouds that pass over the hill
one cloud looks like a fox and one looks like a dog but none looks like a hen"""


def run(size):
    counts: dict[str, int] = {}
    for _round in range(size):
        for word in TEXT.split():
            counts[word] = counts.get(word, 0) + 1
    total = 0
    for word in counts:
        total += len(word) * counts[word]
    return total
