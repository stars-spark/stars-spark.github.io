---
title: "Measuring LLM KV Cache Offloading from NVMe to GPU VRAM"
date: 2027-01-02T11:25:00+08:00
draft: false
tags: ["kv-cache", "nvme", "io-uring", "lmcache", "mooncake", "benchmark"]
cover: "/images/kv-offload-bench/gpu_h2d_and_spectrum.png"
summary: "O_DIRECT NVMe and RTX 4080 GPU VRAM measurements using kv-offload-bench v0.3.0, examining queue oversubscription, TP/layer-wise small-chunk collapse, upstream LMCache FSConnector, mmap page faults, and pinned CUDA H2D pipelines."
---

Storage microbenchmarks bundled with open-source KV cache systems rarely share a common methodology. Some sum per-thread latencies in the throughput denominator, others hash payloads inside the timed loop, and many omit `O_DIRECT` cold-read isolation. To establish a reproducible baseline, I built [kv-offload-bench](https://github.com/stars-spark/kv-offload-bench) (`v0.3.0`), a C++20 benchmark and audit tool supporting six native kernel backends, six external ecosystem adapters, multi-directory sharding, and an optional CUDA VRAM H2D/D2H pipeline. Every run uses `std::barrier` wall-clock timing, `O_DIRECT` cold reads, and out-of-window full-byte verification.

All numbers below were measured on a single Samsung SSD 990 PRO 1TB NVMe drive and an NVIDIA RTX 4080 Laptop GPU under Linux `7.0.0`, `ext4`, GCC `15.2`, and CUDA `13.1`, with zero verification mismatches.

> [!SUMMARY]
> On a single PCIe Gen4 NVMe drive, `1T × io_depth=16` already saturates `6.68 GB/s` at `1.0 ms` P99, whereas scaling to 4 threads drops aggregate throughput to `5.04 GB/s`. At `64 KiB` and below under TP/layer-wise slicing, one-file-per-chunk layouts (including upstream LMCache `FSConnector`) lose ~2/3 of drive bandwidth to filesystem metadata (`1.81` vs. `5.86 GB/s` pre-allocated `io_uring`). Coalescing chunks to pre-allocated extents recovers over `3×` bandwidth.

## 1. Queue-depth oversubscription on single-drive NVMe

Increasing worker threads and queue depth together often degrades both aggregate bandwidth and tail latency on a single consumer PCIe Gen4 drive.

![Thread scaling and P99 read latency on Samsung SSD 990 PRO](/images/kv-offload-bench/throughput_scaling.png)

At 256 KiB random cold reads, a single `io_uring` or `libaio` worker with `io_depth=16` (4 MiB in flight) reaches 6.63–6.68 GB/s at 1.0 ms P99, or 3.5× single-thread `psync` (1.91 GB/s). Scaling to 4 threads at `io_depth=16` (16 MiB in flight) reduces throughput to 5.04 GB/s—matching the 4-job `fio` ceiling of 5.041 GB/s—while raising P99 latency to 4.09 ms. On 2 MiB `llama3-8b` blocks, `4T × QD=16` increases P99 latency to 28–62 ms. Under 80% read / 20% write mixed traffic, async pipelining still holds a clear advantage: `io_uring` sustains 3.79 GB/s versus 1.73 GB/s for synchronous `psync` (2.19×).

Because the oversubscription knee depends on the drive controller and block size, `kv-offload-bench --advise` sweeps `(threads, io_depth)` under a target P99 SLO and reports the highest-throughput configuration that stays within budget.

## 2. Granularity collapse under TP sharding and layer-wise offloading

Full-layer 16-token KV blocks are relatively large (2048 KiB for Llama-3-8B, 1100 KiB for DeepSeek-V3 MLA). Under 8-way tensor parallelism or layer-by-layer asynchronous offloading, individual I/O sizes shrink sharply: 256 KiB for Llama-3-8B TP=8 blocks, 64 KiB for Llama-3-8B single-layer slices, 20 KiB for DeepSeek-V3 MLA single-layer slices, and 8 KiB for Llama-3-8B TP=8 single-layer slices.

![KV transfer granularity collapse across TP sharding and layer-wise layouts](/images/kv-offload-bench/tp_granularity_collapse.png)

At 256 KiB and above, pre-allocated extent reads (`io_uring`, 6.64 GB/s) and one-chunk-per-file reads (`per_file`, 5.53 GB/s) remain within roughly 20% of each other. At 64 KiB and below, per-op `openat`, `pread`, and `close` metadata overhead dominates: `per_file` drops to 2.06 GB/s at 64 KiB and 0.79 GB/s at 8 KiB, while pre-allocated `io_uring` sustains 5.96 GB/s and 2.68 GB/s (2.9×–3.4× higher).

## 3. Upstream LMCache `FSConnector` and Mooncake FAST'25 trace replay

Using `scripts/bench_upstream_engines.py`, we compiled upstream LMCache's native C++ `FSConnector` (`LMCache/LMCache@70319cd`, `use_odirect=true`, 4 workers, 4 read workers, batch size 16) in `/dev/shm` and ran identical `O_DIRECT` random reads alongside a 300-request replay of Mooncake FAST'25 `conversation_trace.jsonl`.

![Upstream LMCache FSConnector comparison and Mooncake FAST'25 trace replay](/images/kv-offload-bench/upstream_and_trace.png)

| Chunk Size (`O_DIRECT`) | `fio` Ceiling | `kvob io_uring` | `kvob per_file` (4T) | Upstream LMCache `FSConnector` | LMCache `% of fio` |
| :---: | :---: | :---: | :---: | :---: | :---: |
| `256 KiB` | 6.47 GB/s | 6.67 GB/s | 5.59 GB/s | 4.94 GB/s | 76.4% |
| `64 KiB` | 5.37 GB/s | 5.86 GB/s | 2.09 GB/s | 1.81 GB/s | 33.7% |
| `16 KiB` | 2.80 GB/s | 3.69 GB/s | 1.21 GB/s | 0.98 GB/s | 35.0% |

The zero-dependency `per_file` baseline tracks upstream `LMCache FSConnector` across all three granularities; the additional 12%–19% overhead comes from key-to-filename parsing and worker-pool dispatch. For layer-wise deployments operating at 64 KiB or below, coalescing chunks into pre-allocated extents or multi-layer tiles recovers more than 3× bandwidth on the same drive.

During the write-heavy cold-start segment of `conversation_trace.jsonl`, pre-allocated `libaio` sustained 6.73 GB/s (1.11 ms read P99), whereas `per_file` dropped to 2.52 GB/s under `ext4` file-creation and journal metadata contention.

## 4. End-to-end NVMe-to-VRAM pipeline and `mmap` cold faults

Stopping measurements at host DRAM omits the PCIe hop into GPU memory. Using `--sink` on the RTX 4080 Laptop GPU with out-of-window `cudaMemcpyDeviceToHost` VRAM verification isolates both host-staging and kernel-interface costs.

![End-to-end NVMe to RTX 4080 VRAM pipeline and 6-backend kernel spectrum](/images/kv-offload-bench/gpu_h2d_and_spectrum.png)

Overlapping `io_uring` `O_DIRECT` reads with `cudaHostAlloc` pinned double-buffers and multi-stream `cudaMemcpyAsync` sustains 4.79 GB/s (256 KiB), 5.70 GB/s (1100 KiB DeepSeek-V3 MLA), and 5.99 GB/s (2048 KiB Llama-3-8B) all the way into GPU VRAM. Replacing pinned staging with pageable host buffers and synchronous `cudaMemcpy` reduces end-to-end VRAM throughput to 2.56–3.24 GB/s (1.85×–1.97× slower).

Across all six native backends on 256 KiB cold random reads, `io_uring` (6.66 GB/s), `io_uring_sqpoll` (6.60 GB/s), and `libaio` (6.60 GB/s) perform within 1% of one another at 1.01–1.02 ms P99. Four-thread `mmap` drops to 0.85 GB/s (7.8× slower than `io_uring`) with a bimodal latency profile: 0.05 ms P50 on warm page revisits versus 3.74 ms P99 on cold major page faults.

## 5. NVMe reload versus GPU prefill recomputation

Whether KV reloading improves TTFT depends on the ratio between active prefill FLOPs per token and KV cache bytes per token. Running `kv-offload-bench --breakeven` contrasts two regimes:

- DeepSeek-V3 MLA (68 KiB/tok, 37B active parameters) on an RTX 4090 paired with a 6.6 GB/s NVMe drive favors SSD reload across nearly all practical context lengths (350 ms reload versus >40 s recomputation at 32K context under a full prefix hit).
- Llama-3-8B (128 KiB/tok, 8B parameters) on an H100 SXM paired with a 5.0 GB/s drive yields only 1.20×–1.25× speedup at 1K–2K context; on a slower 1–2 GB/s cloud volume, GPU recomputation remains faster at short contexts until quadratic attention dominates.

## Reproduction

`kv-offload-bench` is MIT-licensed and builds on Linux with CMake and a C++20 compiler (`liburing-dev` and CUDA Toolkit are auto-detected when installed). Source code, raw JSON archives, and plotting scripts are available at [stars-spark/kv-offload-bench](https://github.com/stars-spark/kv-offload-bench).

```bash
git clone https://github.com/stars-spark/kv-offload-bench.git
cd kv-offload-bench && cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build -j
./build/kv-offload-bench --advise --block-kb 256 --slo-p99-ms 2.0 --dir /path/on/nvme/tmp
```
