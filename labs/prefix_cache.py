"""Show how shared token prefixes translate to hits on complete chunks."""

import argparse
from hashlib import sha256
from typing import Iterator


def chunk_keys(tokens: tuple[int, ...], chunk_size: int) -> Iterator[bytes]:
    parent_key = bytes(sha256().digest_size)
    full_end = len(tokens) - len(tokens) % chunk_size
    for start in range(0, full_end, chunk_size):
        block = tokens[start : start + chunk_size]
        block_bytes = b"".join(token.to_bytes(4, "big") for token in block)
        parent_key = sha256(parent_key + block_bytes).digest()
        yield parent_key


def shared_prefix_length(left: tuple[int, ...], right: tuple[int, ...]) -> int:
    length = 0
    for left_token, right_token in zip(left, right):
        if left_token != right_token:
            break
        length += 1
    return length


def lookup(tokens: tuple[int, ...], chunk_size: int, cached_keys: set[bytes]) -> int:
    hit_tokens = 0
    for key in chunk_keys(tokens, chunk_size):
        if key not in cached_keys:
            break
        hit_tokens += chunk_size
    return hit_tokens


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--chunk-size", type=int, default=4, help="Tokens in one cache chunk")
    args = parser.parse_args()
    if args.chunk_size < 1:
        parser.error("--chunk-size must be positive")

    original = tuple(range(1, 11))
    probes = (
        ("same prompt", original),
        ("changed tail", original[:8] + (91, 92)),
        ("changed token 7", original[:6] + (99,) + original[7:]),
        ("changed token 1", (99,) + original[1:]),
    )
    original_keys = list(chunk_keys(original, args.chunk_size))
    cached_keys = set(original_keys)
    print(f"Stored prompt: {original}. Chunk size: {args.chunk_size}.")
    print(f"{'request':<28}{'shared prefix':>15}{'reusable tokens':>18}")
    cold_hits = lookup(original, args.chunk_size, set())
    print(f"{'cold request':<28}{0:>15}{cold_hits:>18}")

    for label, tokens in probes:
        prefix = shared_prefix_length(original, tokens)
        hits = lookup(tokens, args.chunk_size, cached_keys)
        print(f"{label:<28}{prefix:>15}{hits:>18}")

    if original_keys:
        cached_keys.remove(original_keys[0])
        hits = lookup(original, args.chunk_size, cached_keys)
        print(f"{'first cache chunk evicted':<28}{len(original):>15}{hits:>18}")


if __name__ == "__main__":
    main()
