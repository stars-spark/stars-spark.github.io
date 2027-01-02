---
title: "Fixing Multi-Threaded Throughput Accounting in Mooncake's Storage Benchmark"
date: 2026-12-11T16:05:00+08:00
draft: false
tags: ["mooncake", "open-source", "storage", "benchmark", "cpp"]
cover: "/images/covers/mooncake-pr-6119.png"
summary: "Notes on kvcache-ai/Mooncake#6119: diagnosing why multi-threaded storage throughput fell with thread count, moving verification out of timed windows with a latch, and validating against fio."
---

This note documents [kvcache-ai/Mooncake#6119](https://github.com/kvcache-ai/Mooncake/pull/6119), a single-file fix in `mooncake-store/benchmarks/storage_backend_bench.cpp`.

During cold-read runs on a single Samsung 990 PRO NVMe drive, 16 threads in `concurrent_load` moved 12.5 GiB in 2.9 seconds — roughly 4.4 GB/s, consistent with `fio`. Yet the benchmark reported 315 MB/s. Increasing the thread count from 1 to 16 caused the reported rate to drop from 569 MB/s to 315 MB/s.

## Root cause

`BenchmarkStats` computed throughput as total bytes divided by the sum of per-operation latencies:

$$
\text{Throughput}_{\text{old}} = \frac{\text{total\_bytes}}{\sum_{i} \text{latency}_i}
$$

With a single sequential thread, the latency sum approximates wall-clock time. With $N$ concurrent threads, latencies overlap, so the denominator expands to roughly $N \times T_{\text{wall}}$ and the ratio collapses to a per-thread rate. Under higher concurrency, contention increases per-op latency faster than aggregate bandwidth grows, causing the reported number to fall as more threads are added.

## Three coupled issues in the same path

Inspecting `load` and `concurrent_load` exposed three related defects:

1. `concurrent_load` executed `VerifyBuffer` between the start and end latches, and `load` verified inline after starting its timer. Switching to wall-clock throughput alone would fold verification CPU time into I/O time.
2. `concurrent_load` ignored `--verify` and `--verify_rate`, verifying every batch unconditionally instead of calling `ShouldVerify()`.
3. `concurrent_load` never called `CheckVerification()`. Mismatches appeared in per-run logs but did not update the global counter, leaving the exit code at `0` and rendering `--fail_fast` ineffective.

## Implementation

All changes stay inside `mooncake-store/benchmarks/storage_backend_bench.cpp`.

First, `GetThroughputMBps()` now divides total bytes by `GetElapsedSeconds()`, and the summary header reads `MB/s (wall)`. The latency-sum metric is retained separately as `GetBusyRateMBps()` (per-thread busy rate) to keep harness overhead observable:

```cpp
double GetThroughputMBps() const {
    double wall_clock_sec = GetElapsedSeconds();
    return (wall_clock_sec > 0)
               ? (static_cast<double>(total_bytes_) / MB) / wall_clock_sec
               : 0;
}

double GetBusyRateMBps() const {
    double backend_time_sec = total_backend_time_ms_ / 1000.0;
    return (backend_time_sec > 0)
               ? (static_cast<double>(total_bytes_) / MB) / backend_time_sec
               : 0;
}
```

Second, a new `VerifyReadback()` helper re-reads batches selected by `ShouldVerify()` after the timer stops and verifies them via the `slice.ptr` entries left in the load map (accommodating backends that redirect slice pointers). In `concurrent_load`, a `timer_stopped` latch holds threads that finish early until the main thread stops the clock, preventing readback I/O from contending with threads still being timed.

Third, `concurrent_load` now wires up `ShouldVerify()` and `CheckVerification()`.

## Before/after comparison and `fio` reference

Before and after builds were run alternately on the same host (Samsung 990 PRO 1 TB, ext4, Linux 7.0.0-44, 20 cores, 30 GiB RAM), taking medians of 3 runs each. Configuration: Bucket backend, 128 KiB values, batch size 32, 200 batches per thread, `--cache_mode=drop_cache_external` to drop the page cache between pre-population and timed reads. Reference `fio` runs used `rw=randread bs=128k ioengine=psync direct=0` with the page cache dropped before each run.

| Threads | Before: reported MB/s | Before: bytes / wall | After: reported MB/s | `fio` randread 128k (cold, MB/s) |
| --- | --- | --- | --- | --- |
| 1 | 569 | 457 | 510 | 529 |
| 2 | 594 | 964 | 1054 | 1069 |
| 4 | 629 | 2105 | 2221 | 2756 |
| 8 | 575 | 3951 | 4005 | 3816 |
| 16 | 315 | 4429 | 4404 | 4330 |

Reported throughput now matches `bytes / wall` and tracks `fio` from 1 thread (`510` vs `529 MB/s`) to 16 threads (`4404` vs `4330 MB/s`). Single-threaded cold `load` wall time dropped from `4.16 s` to `3.59 s` after removing inline verification from the timed loop.

## Behavioral boundaries

Three semantic changes were documented explicitly in the PR:

- Verification checks a post-timer readback of stored data (matching `offload`), catching stored corruption but not single-read transient glitches.
- `load --fail_fast` now exits after the readback pass rather than on the first bad key, preserving the same error and exit code.
- Single-threaded `offload` wall-clock throughput includes `FillBuffer` and request setup (~15% of wall time on this host); the existing harness-overhead warning triggers accordingly and `Busy rate` preserves the backend-only figure.
