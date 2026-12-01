"""Measure single-token requests and LMCache chunk loads using local vLLM inference."""

import argparse
import math
import os
from pathlib import Path
import random
import re
import secrets
import time
from urllib.error import URLError
from urllib.request import urlopen


CHUNK_COUNTERS = re.compile(
    r"^(lmcache_mp_(?:l1_write_chunks|num_chunks_loaded)_total)(?:\{.*\})?[ \t]+(\S+)",
    re.MULTILINE,
)
METRICS_URL = "http://127.0.0.1:8080/metrics"
CHUNK_SIZE = 256


def cache_counters(metrics_url: str) -> tuple[int, int]:
    # Prometheus has no series for a counter until its first event.
    with urlopen(metrics_url, timeout=10) as response:
        metrics = response.read().decode("utf-8")
    written = "lmcache_mp_l1_write_chunks_total"
    loaded = "lmcache_mp_num_chunks_loaded_total"
    totals = {written: 0, loaded: 0}
    for name, value in CHUNK_COUNTERS.findall(metrics):
        totals[name] += int(float(value))
    return totals[written], totals[loaded]


def wait_for_chunks(
    label: str, before: tuple[int, int], expected: tuple[int, int], timeout: float
) -> tuple[int, int]:
    deadline = time.monotonic() + timeout
    while True:
        written, loaded = cache_counters(METRICS_URL)
        delta = written - before[0], loaded - before[1]
        if min(delta) < 0:
            raise ValueError(f"{label}: LMCache counters reset during the request.")
        if delta == expected:
            return delta

        state = (
            f"{label}: expected {expected[0]} writes and {expected[1]} loads, "
            f"observed {delta[0]} and {delta[1]}"
        )
        if delta[0] > expected[0] or delta[1] > expected[1]:
            raise ValueError(f"{state}. Check the seed and use a dedicated LMCache server.")
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError(f"{state} within {timeout:g}s. Check the LMCache commit logs.")
        time.sleep(min(0.2, remaining))


def run(args: argparse.Namespace) -> None:
    if args.lmcache:
        cache_counters(METRICS_URL)

    # The offline API can run the model in this process and only needs token IDs.
    os.environ.setdefault("VLLM_ENABLE_V1_MULTIPROCESSING", "0")
    os.environ.setdefault("VLLM_USE_V2_MODEL_RUNNER", "0")
    os.environ.setdefault("VLLM_USE_FLASHINFER_SAMPLER", "0")
    os.environ.setdefault("VLLM_NO_USAGE_STATS", "1")
    from vllm import LLM, SamplingParams
    from vllm.config import KVTransferConfig

    transfer = None
    if args.lmcache:
        transfer = KVTransferConfig(
            kv_connector="LMCacheMPConnector",
            kv_connector_module_path="lmcache.integration.vllm.lmcache_mp_connector",
            kv_role="kv_both",
            kv_connector_extra_config={
                "lmcache.mp.host": "127.0.0.1",
                "lmcache.mp.port": 5555,
                "lmcache.mp.mp_transfer_mode": "engine_driven",
            },
        )

    llm = LLM(
        model=str(args.model_dir.resolve()),
        skip_tokenizer_init=True,
        load_format="dummy",
        generation_config="vllm",
        dtype="float16",
        enforce_eager=True,
        max_model_len=4096,
        max_num_seqs=1,
        max_num_batched_tokens=4096,
        block_size=16,
        gpu_memory_utilization=0.50,
        kv_cache_memory_bytes=512 * 1024**2,
        enable_prefix_caching=False,
        kv_transfer_config=transfer,
    )
    sampling = SamplingParams(max_tokens=1, temperature=0, ignore_eos=True, detokenize=False)

    seed = args.seed if args.seed is not None else secrets.randbits(32)
    generator = random.Random(seed)
    prefix = [generator.randrange(256, 8192) for _ in range(args.prefix_tokens)]
    tail_size = 8
    if (len(prefix) + tail_size) % CHUNK_SIZE == 0:
        # Leave a tail after the final full chunk for the model to compute.
        tail_size += 1
    prompt_size = len(prefix) + tail_size
    full_chunks = prompt_size // CHUNK_SIZE
    shared_chunks = len(prefix) // CHUNK_SIZE

    if args.expect_resident:
        prompts = [("resident prefix", prefix + [82] * tail_size, shared_chunks)]
    else:
        warmup = [generator.randrange(8192, 16384) for _ in range(prompt_size)]
        prompts = [
            ("warmup", warmup, 0),
            ("cold", prefix + [80] * tail_size, 0),
            ("shared prefix", prefix + [81] * tail_size, shared_chunks),
            ("changed first token", [16384] + prefix[1:] + [81] * tail_size, 0),
        ]

    print(f"Seed: {seed}. Prefix: {len(prefix)} tokens. Prompt: {prompt_size} tokens.")
    print(f"{'request':<22}{'latency (ms)':>14}{'L1 writes':>14}{'worker loads':>15}")
    for label, tokens, expected_loads in prompts:
        before = cache_counters(METRICS_URL) if args.lmcache else (0, 0)
        started = time.perf_counter()
        result = llm.generate({"prompt_token_ids": tokens}, sampling, use_tqdm=False)
        latency = (time.perf_counter() - started) * 1000
        if len(result[0].outputs[0].token_ids) != 1:
            raise ValueError("Expected one generated token per request.")
        writes, loads = "-", "-"
        if args.lmcache:
            if args.settle_seconds:
                time.sleep(args.settle_seconds)
            expected = full_chunks - expected_loads, expected_loads
            writes, loads = wait_for_chunks(label, before, expected, args.wait_timeout)
        if label != "warmup":
            print(f"{label:<22}{latency:>14.1f}{writes:>14}{loads:>15}")


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--model-dir", type=Path, default=Path(".cache/qwen3-0.6b"),
        help="Directory with the Qwen3-0.6B config.json",
    )
    parser.add_argument("--lmcache", action="store_true", help="Connect to the local LMCache server")
    parser.add_argument(
        "--prefix-tokens", type=int, default=1024, metavar="256..2048",
        help="Number of identical token IDs in the pair",
    )
    parser.add_argument("--seed", type=int, help="Reproduce the same prefix across runs")
    parser.add_argument(
        "--expect-resident", action="store_true",
        help="Verify reuse from an earlier process with the same seed and prefix length",
    )
    parser.add_argument(
        "--wait-timeout", type=float, default=30.0,
        help="Seconds to wait for expected LMCache counters after each request",
    )
    parser.add_argument(
        "--settle-seconds", type=float, default=0.0,
        help="Optional extra delay before checking LMCache counters",
    )
    args = parser.parse_args()
    if not 256 <= args.prefix_tokens <= 2048:
        parser.error("--prefix-tokens must be between 256 and 2048")
    if args.expect_resident and (not args.lmcache or args.seed is None):
        parser.error("--expect-resident requires --lmcache and an explicit --seed")
    if not math.isfinite(args.wait_timeout) or args.wait_timeout <= 0:
        parser.error("--wait-timeout must be finite and positive")
    if not math.isfinite(args.settle_seconds) or args.settle_seconds < 0:
        parser.error("--settle-seconds must be finite and nonnegative")
    if not (args.model_dir / "config.json").is_file():
        parser.error("Download the Qwen3-0.6B config.json as described in docs/labs/vllm-mp.md.")
    try:
        run(args)
    except (URLError, TimeoutError, ValueError) as error:
        parser.exit(1, f"Probe failed: {error}\n")


if __name__ == "__main__":
    main()
