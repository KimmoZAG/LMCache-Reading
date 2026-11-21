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


LOADED_CHUNKS = re.compile(
    r"^lmcache_mp_num_chunks_loaded_total(?:\{.*\})?[ \t]+(\S+)", re.MULTILINE
)
METRICS_URL = "http://127.0.0.1:8080/metrics"


def loaded_chunks(metrics_url: str) -> int:
    # The counter has no series until the first successful retrieve.
    with urlopen(metrics_url, timeout=10) as response:
        metrics = response.read().decode("utf-8")
    return sum(int(float(value)) for value in LOADED_CHUNKS.findall(metrics))


def run(args: argparse.Namespace) -> bool:
    # The offline API can run the model in this process and only needs token IDs.
    os.environ.setdefault("VLLM_ENABLE_V1_MULTIPROCESSING", "0")
    os.environ.setdefault("VLLM_USE_V2_MODEL_RUNNER", "0")
    os.environ.setdefault("VLLM_USE_FLASHINFER_SAMPLER", "0")
    os.environ.setdefault("VLLM_NO_USAGE_STATS", "1")
    from vllm import LLM, SamplingParams
    from vllm.config import KVTransferConfig

    transfer = None
    if args.lmcache:
        loaded_chunks(METRICS_URL)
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
    warmup = [generator.randrange(8192, 16384) for _ in range(args.prefix_tokens + 8)]
    prompts = (
        ("cold", prefix + [80] * 8),
        ("shared prefix", prefix + [81] * 8),
        ("changed first token", [16384] + prefix[1:] + [81] * 8),
    )

    print(f"Seed: {seed}. Prefix: {len(prefix)} tokens. Prompt: {len(prompts[0][1])} tokens.")
    llm.generate({"prompt_token_ids": warmup}, sampling, use_tqdm=False)
    if args.lmcache:
        time.sleep(args.settle_seconds)

    print(f"{'request':<22}{'latency (ms)':>14}{'LMCache loaded chunks':>25}")
    loads = []
    for label, tokens in prompts:
        before = loaded_chunks(METRICS_URL) if args.lmcache else 0
        started = time.perf_counter()
        result = llm.generate({"prompt_token_ids": tokens}, sampling, use_tqdm=False)
        latency = (time.perf_counter() - started) * 1000
        if len(result[0].outputs[0].token_ids) != 1:
            raise ValueError("Expected one generated token per request.")
        loaded = "-"
        if args.lmcache:
            # Give asynchronous stores and metric events time to finish.
            time.sleep(args.settle_seconds)
            delta = loaded_chunks(METRICS_URL) - before
            if delta < 0:
                raise ValueError("The LMCache counter reset during the probe.")
            loads.append(delta)
            loaded = str(delta)
        print(f"{label:<22}{latency:>14.1f}{loaded:>25}")

    if not args.lmcache:
        return True
    cold, shared, changed = loads
    return cold == 0 and shared > 0 and changed == 0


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
    parser.add_argument("--seed", type=int, help="Reuse a prompt set on a fresh server")
    parser.add_argument(
        "--settle-seconds", type=float, default=4.0,
        help="Wait for LMCache stores and metrics after each request",
    )
    args = parser.parse_args()
    if not 256 <= args.prefix_tokens <= 2048:
        parser.error("--prefix-tokens must be between 256 and 2048")
    if not math.isfinite(args.settle_seconds) or args.settle_seconds < 0:
        parser.error("--settle-seconds must be finite and nonnegative")
    if not (args.model_dir / "config.json").is_file():
        parser.error("Download the Qwen3-0.6B config.json as described in labs/vllm-mp.md.")
    try:
        success = run(args)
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
