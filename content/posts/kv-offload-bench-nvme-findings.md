---
title: "Why More Async Concurrency Can Slow Down LLM KV Cache Offloading on NVMe"
date: 2027-01-02T11:25:00+08:00
draft: false
tags: ["kv-cache", "nvme", "io-uring", "lmcache", "mooncake", "benchmark"]
summary: "Real O_DIRECT NVMe and RTX 4080 GPU VRAM measurements using kv-offload-bench v0.3.0: queue-depth oversubscription, TP/layer-wise small-chunk collapse, upstream LMCache FSConnector vs io_uring, mmap page-fault cliffs, and pinned vs pageable CUDA H2D pipelines."
---

While contributing storage and benchmark fixes to open-source KV cache systems, I kept running into the same problem: every engine ships a slightly different microbenchmark, making it hard to separate genuine storage bottlenecks from measurement noise. To have a single reproducible ruler, I built [kv-offload-bench](https://github.com/stars-spark/kv-offload-bench) (`v0.3.0`) — a C++20 benchmark, optional CUDA VRAM H2D pipeline, Mooncake trace replayer, concurrency advisor, and correctness audit suite anchored against `fio`, alongside zero-placeholder adapters for LMCache, Mooncake, Huawei UCM, NVIDIA NIXL, SGLang HiCache, and `llama.cpp`.

Running it with strict `O_DIRECT` cold reads and out-of-window byte verification on a **Samsung SSD 990 PRO 1TB** (`ext4`, Linux `7.0.0`) turned up three counter-intuitive results that directly affect how serving teams configure KV offloading.

## 1. Stacking `threads × io_depth` hurts both throughput and tail latency

A common reflex when tuning `io_uring` or `libaio` for KV cache offloading is to spawn 4–8 worker threads with deep queues (`io_depth=16` or `32`). On a single consumer PCIe Gen4 NVMe drive, that reflex backfires:

![Thread Scaling on Samsung SSD 990 PRO](/images/kv-offload-bench/throughput_scaling.png)

- A **single** `io_uring` or `libaio` thread with `io_depth=16` (`4 MiB` in flight at `256 KiB` chunks) already saturates the drive at **6.63–6.68 GB/s** with a **1.0 ms P99** — **3.5×** faster than single-thread `psync` (`1.91 GB/s`).
- Raising concurrency to `4T × QD=16` (`16 MiB` in flight) drops throughput down to **5.04 GB/s** (matching `fio`'s `5.041 GB/s` 4-job ceiling within 0.1%) while pushing P99 latency up **4×** to **4.09 ms**. On full 2 MiB `llama3-8b` blocks, `4T × QD=16` inflates P99 to **28–62 ms**.
- Under mixed `80% read / 20% write` workloads (concurrent prefill eviction plus cache-hit reload), async I/O still wins decisively: `io_uring` sustains **3.79 GB/s** vs `1.73 GB/s` for synchronous `psync` (**2.19×**).

This is why `kv-offload-bench --advise` sweeps `(threads, io_depth)` under a user-specified P99 SLO and explicitly warns when in-flight bytes cross the drive's oversubscription knee.

## 2. TP sharding and layer-wise offloading expose a 3–4× per-file collapse

Full-layer 16-token KV blocks look large on paper (`2048 KiB` for Llama-3-8B, `1100 KiB` for DeepSeek-V3 MLA). In production deployments with **Tensor Parallelism (`TP=8`)** or **layer-by-layer asynchronous offloading**, each I/O transfer shrinks dramatically:

- `llama3-8b` `TP=8` full block: `256 KiB`
- `llama3-8b` `TP=1` single-layer slice: `64 KiB`
- `deepseek-v3-mla` single-layer slice: `20 KiB`
- `llama3-8b` `TP=8` single-layer slice: `8 KiB`

![TP & Layer-Wise KV Granularity Collapse](/images/kv-offload-bench/tp_granularity_collapse.png)

At `256 KiB` and above, pre-allocated extent reads (`io_uring`) and one-chunk-per-file reads (`per_file`, doing `openat -> pread -> close` per chunk) stay reasonably close (`6.64` vs `5.53 GB/s`). Once transfer granularity drops to `64 KiB` and below, VFS path lookup and file open/close overhead dominate: `per_file` collapses to **2.06 GB/s** at `64 KiB` and **0.79 GB/s** at `8 KiB`, while pre-allocated `io_uring` still delivers **5.96 GB/s** and **2.68 GB/s** (**2.9×–3.4×** higher).

## 3. Benchmarking upstream LMCache `FSConnector` and Mooncake FAST'25 traces

To check how a real production KV offloading connector behaves on the same disk, `scripts/bench_upstream_engines.py` compiles upstream **LMCache's native C++ `FSConnector`** (`LMCache/LMCache@70319cd`, `use_odirect=true`, 4 workers + 4 read workers, batch=16) in an isolated `/dev/shm` sandbox and runs the exact same `O_DIRECT` random read suite, alongside replaying 300 real requests from **Mooncake FAST'25 `conversation_trace.jsonl`**:

![Upstream LMCache FSConnector and Mooncake Trace Replay](/images/kv-offload-bench/upstream_and_trace.png)

| Chunk Size (`O_DIRECT`) | `fio` Ceiling | `kvob io_uring` | `kvob per_file` (`4T`) | Upstream **LMCache `FSConnector`** |
| :---: | :---: | :---: | :---: | :---: |
| `256 KiB` | 6.47 GB/s | **6.67 GB/s** | 5.59 GB/s | **4.94 GB/s** (`76.4%` of `fio`) |
| `64 KiB` | 5.37 GB/s | **5.86 GB/s** | 2.09 GB/s | **1.81 GB/s** (`33.7%` of `fio`) |
| `16 KiB` | 2.80 GB/s | **3.69 GB/s** | 1.21 GB/s | **0.98 GB/s** (`35.0%` of `fio`) |

Two practical takeaways stand out:

1. Our zero-dependency `per_file` backend tracks upstream `LMCache FSConnector` closely across all three sizes; the extra ~12–19% gap reflects key-to-filename parsing and worker-pool dispatch. For any serving team offloading layer-wise chunks (`≤ 64 KiB`), aggregating chunks into pre-allocated extents (or larger multi-layer tiles) yields a **3×+ bandwidth recovery** without changing hardware.
2. During cold-start write-heavy segments of `conversation_trace.jsonl`, asynchronous pre-allocated `libaio` sustained **6.73 GB/s** (`1.11 ms` read P99), whereas `per_file` dropped to **2.52 GB/s** under ext4 file creation and metadata contention.

## 4. End-to-end `NVMe → GPU VRAM` and why `mmap` collapses on cold KV reads

Measuring only `NVMe → Host DRAM` leaves out the final PCIe hop into GPU VRAM. Using `kv-offload-bench --sink` on a **Samsung SSD 990 PRO 1TB + NVIDIA RTX 4080 Laptop GPU** (with out-of-window `cudaMemcpyDeviceToHost` VRAM verification), two architectural choices dominate real serving bandwidth:

![GPU VRAM Pipeline and 6-Backend Kernel Spectrum](/images/kv-offload-bench/gpu_h2d_and_spectrum.png)

- **Pinned async double-buffering vs pageable staging**: overlapping `io_uring` `O_DIRECT` reads with `cudaHostAlloc` pinned staging pools and multi-stream `cudaMemcpyAsync` sustains **4.79 GB/s** (`256 KiB`), **5.70 GB/s** (`1100 KiB` DeepSeek-V3 MLA), and **5.99 GB/s** (`2048 KiB` Llama-3-8B) all the way into GPU VRAM. Using pageable host buffers cuts end-to-end GPU reload bandwidth nearly in half (**2.56–3.24 GB/s**, a **1.85×–1.97×** slowdown).
- **`mmap` cold page faults**: at `256 KiB` cold random reads, `mmap` (`4T`) collapses to **0.85 GB/s** with a misleading bimodal latency profile (`0.05 ms` P50 on revisited warm pages vs `3.74 ms` P99 on cold major faults) — **7.8× slower** than `io_uring` (**6.66 GB/s**, `1.01 ms` P99) and `io_uring_sqpoll` (**6.60 GB/s**, `1.02 ms` P99).

## 5. When does NVMe offloading actually beat GPU recomputation?

Whether reading KV blocks from NVMe improves TTFT depends strongly on the ratio between active model FLOPs per token and KV bytes per token. Running `kv-offload-bench --breakeven` shows two contrasting regimes:

- **DeepSeek-V3 MLA (`68 KiB/tok`, `37B` active params) on RTX 4090 + `6.6 GB/s` NVMe**: NVMe reload beats GPU prefill almost immediately (at `32K` context with `100%` hit: `350 ms` reload vs `40.8 s` recompute).
- **Llama-3-8B (`128 KiB/tok`, `8B` params) on H100 SXM + `5.0 GB/s` NVMe**: at short `1K–2K` contexts the speedup is slim (`1.20×–1.25×` at `100%` hit), and on a slower `1–2 GB/s` cloud volume GPU recomputation actually wins until quadratic attention pushes context length past the breakeven point.

## Try it on your own drive

The entire tool compiles with CMake + C++20 (`liburing-dev` optional) and includes a one-command sanitized exporter if you want to compare your enterprise NVMe or RAID-0 array:

```bash
git clone https://github.com/stars-spark/kv-offload-bench.git
cd kv-offload-bench && cmake -S . -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build -j
./build/kv-offload-bench --advise --block-kb 256 --slo-p99-ms 2.0 --dir /path/on/nvme/tmp
```

All code, raw JSON measurements, and reproduction scripts are open-source under MIT at [stars-spark/kv-offload-bench](https://github.com/stars-spark/kv-offload-bench).
