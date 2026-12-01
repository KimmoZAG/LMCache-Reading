"""Model prefix lookup, LRU pressure, and a second tier with Python keys."""

import argparse
from collections import OrderedDict
from dataclasses import dataclass
from typing import Optional

from prefix_cache import chunk_keys


CHUNK_SIZE = 4
L1_CAPACITY = 4


@dataclass(frozen=True)
class CacheDomain:
    model: str = "demo-model-v1"
    salt: str = "team-a"


ChunkKey = tuple[CacheDomain, bytes]


def object_keys(tokens: tuple[int, ...], domain: CacheDomain) -> list[ChunkKey]:
    return [(domain, digest) for digest in chunk_keys(tokens, CHUNK_SIZE)]


class TieredCache:
    def __init__(self, l2: Optional[set[ChunkKey]] = None) -> None:
        self.l1: OrderedDict[ChunkKey, None] = OrderedDict()
        self.l2 = l2

    def _put_l1(self, key: ChunkKey) -> None:
        self.l1[key] = None
        self.l1.move_to_end(key)
        if len(self.l1) > L1_CAPACITY:
            self.l1.popitem(last=False)

    def store(self, tokens: tuple[int, ...], domain: CacheDomain) -> None:
        for key in object_keys(tokens, domain):
            self._put_l1(key)
            if self.l2 is not None:
                self.l2.add(key)

    def lookup(self, tokens: tuple[int, ...], domain: CacheDomain) -> tuple[int, int]:
        l1_hits = 0
        prefetched: list[ChunkKey] = []
        for key in object_keys(tokens, domain):
            if key in self.l1:
                self.l1.move_to_end(key)
                l1_hits += 1
            elif self.l2 is not None and key in self.l2:
                prefetched.append(key)
            else:
                break

        # Keep the teaching model's L2 hits resident after the read.
        for key in prefetched:
            self._put_l1(key)
        return l1_hits, len(prefetched)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--l2", action="store_true", help="Simulate a persistent second tier")
    args = parser.parse_args()

    domain = CacheDomain()
    prompt_a = tuple(range(1, 11))
    prompt_b = prompt_a[:8] + (91, 92)
    pressure = tuple(range(101, 113))
    cache = TieredCache(l2=set() if args.l2 else None)

    def show(label: str, active_cache: TieredCache, scope: CacheDomain = domain) -> None:
        l1_hits, l2_hits = active_cache.lookup(prompt_b, scope)
        reused = (l1_hits + l2_hits) * CHUNK_SIZE
        print(f"{label:<32}{l1_hits:>6}{l2_hits:>6}{reused:>10}")

    print(f"Chunk: {CHUNK_SIZE} tokens. L1: {L1_CAPACITY} chunks. L2: {args.l2}.")
    print(f"{'lookup of prompt B':<32}{'L1':>6}{'L2':>6}{'tokens':>10}")
    show("empty cache", cache)
    cache.store(prompt_a, domain)
    show("cache kept across engine change", cache)
    show("different cache salt", cache, CacheDomain(salt="team-b"))
    show("different model", cache, CacheDomain(model="demo-model-v2"))

    cache.store(pressure, domain)
    resident = sum(key in cache.l1 for key in object_keys(prompt_a, domain))
    print(f"L1 still holds {resident} of A's 2 chunks.")
    show("after storing three new chunks", cache)
    show("new cache service", TieredCache(l2=cache.l2))


if __name__ == "__main__":
    main()
