"""Measure first-token latency and LMCache chunk loads for three fixed-shape prompts."""

import argparse
import json
import math
import random
import re
import secrets
import time
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


LOADED_CHUNKS = re.compile(
    r"^lmcache_mp_num_chunks_loaded_total(?:\{.*\})?[ \t]+(\S+)", re.MULTILINE
)


def loaded_chunks(metrics_url: str) -> int:
    # The counter has no series until the first successful retrieve.
    with urlopen(metrics_url, timeout=10) as response:
        metrics = response.read().decode("utf-8")
    return sum(int(float(value)) for value in LOADED_CHUNKS.findall(metrics))


def ttft_ms(base_url: str, model: str, tokens: list[int]) -> float:
    payload = {
        "model": model,
        "prompt": tokens,
        "stream": True,
        "max_tokens": 1,
        "temperature": 0,
        "ignore_eos": True,
        "return_token_ids": True,
    }
    request = Request(
        base_url.rstrip("/") + "/v1/completions",
        json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "Accept": "text/event-stream"},
    )
    first_token_ms = None
    started = time.perf_counter()
    with urlopen(request, timeout=120) as response:
        for line in response:
            if not line.startswith(b"data:"):
                continue
            data = line[len(b"data:") :].strip()
            if data == b"[DONE]":
                if first_token_ms is not None:
                    return first_token_ms
                break
            event = json.loads(data)
            if "error" in event:
                raise ValueError(event["error"])
            choices = event.get("choices", [])
            if first_token_ms is None and choices and choices[0].get("token_ids"):
                first_token_ms = (time.perf_counter() - started) * 1000
    raise ValueError("The completion stream ended without both a generated token and [DONE].")


def run(args: argparse.Namespace) -> bool:
    seed = args.seed if args.seed is not None else secrets.randbits(32)
    generator = random.Random(seed)
    prefix = [generator.randrange(256, 8192) for _ in range(args.prefix_tokens)]
    warmup = [generator.randrange(8192, 16384) for _ in range(args.prefix_tokens + 8)]
    prompts = (
        ("cold", prefix + [80] * 8),
        ("shared prefix", prefix + [81] * 8),
        ("changed first token", [16384] + prefix[1:] + [81] * 8),
    )

    print(f"Seed: {seed}. Prefix: {len(prefix)} tokens. Prompt: {len(prompts[0][1])} tokens.")
    ttft_ms(args.server, args.model, warmup)
    if args.metrics_url:
        time.sleep(args.settle_seconds)

    print(f"{'request':<22}{'TTFT (ms)':>12}{'LMCache loaded chunks':>25}")
    loads = []
    for label, tokens in prompts:
        before = loaded_chunks(args.metrics_url) if args.metrics_url else 0
        latency = ttft_ms(args.server, args.model, tokens)
        loaded = "-"
        if args.metrics_url:
            # Give asynchronous stores and metric events time to finish.
            time.sleep(args.settle_seconds)
            delta = loaded_chunks(args.metrics_url) - before
            if delta < 0:
                raise ValueError("The LMCache counter reset during the probe.")
            loads.append(delta)
            loaded = str(delta)
        print(f"{label:<22}{latency:>12.1f}{loaded:>25}")

    if not args.metrics_url:
        return True
    cold, shared, changed = loads
    return cold == 0 and shared > 0 and changed == 0


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--server", default="http://127.0.0.1:8000", help="vLLM base URL")
    parser.add_argument("--model", default="Qwen/Qwen3-0.6B", help="Served model name")
    parser.add_argument("--metrics-url", help="Enable LMCache checks using this Prometheus URL")
    parser.add_argument(
        "--prefix-tokens", type=int, default=1024, metavar="256..2048",
        help="Number of identical token IDs in the pair",
    )
    parser.add_argument("--seed", type=int, help="Reuse a prompt set on a fresh server")
    parser.add_argument(
        "--settle-seconds", type=float, default=1.0,
        help="Wait for LMCache stores and metrics after each request",
    )
    args = parser.parse_args()
    if not 256 <= args.prefix_tokens <= 2048:
        parser.error("--prefix-tokens must be between 256 and 2048")
    if not math.isfinite(args.settle_seconds) or args.settle_seconds < 0:
        parser.error("--settle-seconds must be finite and nonnegative")
    try:
        success = run(args)
    except HTTPError as error:
        parser.exit(1, f"HTTP {error.code}: {error.read().decode('utf-8', errors='replace')}\n")
    except (URLError, TimeoutError, ValueError) as error:
        parser.exit(1, f"Probe failed: {error}\n")
    if not success:
        parser.exit(
            1,
            "Expected zero loads for cold/changed-first-token and positive loads "
            "for the shared prefix. Check the LMCache logs, or retry with a fresh "
            "seed and a longer --settle-seconds.\n",
        )


if __name__ == "__main__":
    main()
