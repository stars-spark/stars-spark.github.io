---
title: "给 Mooncake 修一个基准测试 Bug，为什么 16 线程只跑出 315 MB/s"
date: 2027-01-01T15:32:00+08:00
draft: false
tags: ["mooncake", "open-source", "storage", "benchmark", "cpp"]
summary: "记录我在 kvcache-ai/Mooncake#6119 里排查并修复多线程存储压测吞吐口径错误的全过程，包括顺手挖出的三个校验漏洞、latch 隔离设计与面向审稿人的 fio 对照证据。"
---

第一次给知名开源基础设施项目提 PR，从压测工具或者单测里的异常数字入手往往最稳。这次要聊的是我合并进 [kvcache-ai/Mooncake](https://github.com/kvcache-ai/Mooncake) 的 [PR #6119](https://github.com/kvcache-ai/Mooncake/pull/6119)，改动集中在一个文件 `mooncake-store/benchmarks/storage_backend_bench.cpp`。

起因很直白。在单块 Samsung 990 PRO NVMe 上跑冷读压测，16 个线程在 2.9 秒里实实在在搬完了 12.5 GiB 数据，折算下来大约是 4.4 GB/s，和 `fio` 测出来的裸盘性能一致。但 `storage_backend_bench` 屏幕最后打印出的吞吐只有 315 MB/s。更反常的是，线程数从 1 加到 16，工具报出的吞吐一路往下掉，从 569 MB/s 跌到了 315 MB/s。

## 为什么线程越多，吞吐反而越低

翻开 `BenchmarkStats` 的计算代码，问题一眼就能看出来。原实现把吞吐定义成总字节数除以所有操作延迟的累加和，也就是用下面这条式子算的。

$$
\text{Throughput}_{\text{old}} = \frac{\text{total\_bytes}}{\sum_{i} \text{latency}_i}
$$

单线程顺序执行时，每次操作首尾相接，延迟累加和近似等于墙钟时间，这个公式勉强说得过去。一旦换成 $N$ 个线程并发读写，各线程的延迟在时间轴上是重叠的，把所有线程的延迟直接加起来，分母大概会被放大成 $N \times T_{\text{wall}}$。

算出来的数字自然退化成单个线程的平均速率，而不是整个存储后端的聚合吞吐。线程开得越多，队列和锁竞争越激烈，单次操作的平均延迟拉长，分母膨胀得比分子更快，于是就出现了硬件明明交付了 4.4 GB/s、压测程序却越跑越慢的假象。

## 动手改之前，顺藤摸瓜查出的三个连带问题

如果只把分母从延迟累加和换成墙钟时间，PR 看起来三行就能交差，但顺着调用链把 `load` 和 `concurrent_load` 通读一遍，我发现同一段代码里还藏着三个连带毛病。

第一个问题是数据校验卡在计时窗口里。`concurrent_load` 把 `VerifyBuffer` 放在起止 latch 之间，`load` 也在开启计时器后直接做在线校验。如果贸然改成墙钟吞吐，CPU 校验时间就会被算进存储 I/O 耗时里，测出来的数据照样失真。

第二个问题是开关失效。`concurrent_load` 没有调用 `ShouldVerify()`，直接忽略了命令行传入的 `--verify` 和 `--verify_rate`，不管配成什么都会无条件校验每一个 batch。

第三个问题是失败不报错。`concurrent_load` 从未调用 `CheckVerification()`，就算校验出现不匹配，也只会在单次统计里打印一行，不会累加到全局失败计数器。结果就是进程照样以状态码 0 退出，`--fail_fast` 参数没有生效。

修开源项目的 PR 时，花半小时把周边调用路径理顺，往往比急着交一个局部补丁更有价值。

## 修复思路和多线程计时边界

为了尽量减小审查负担，这次改动克制在 `mooncake-store/benchmarks/storage_backend_bench.cpp` 单个文件内，拆成三步落地。

第一步是把指标口径说清楚。`GetThroughputMBps()` 改成用实测阶段的墙钟时间 `GetElapsedSeconds()` 作分母，汇总表表头同步标明 `MB/s (wall)`。原来的延迟累加口径没有直接删掉，而是保留成独立的 `GetBusyRateMBps()`，明确标注为单线程口径的后端繁忙速率，方便排查调用框架本身有没有额外开销。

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

第二步是把校验挪出计时区。我抽了一个 `VerifyReadback()` 函数，在计时器停止之后，按 `ShouldVerify()` 抽样重读已测的 batch，并且通过 load map 里留下的 `slice.ptr` 读取内容，避免某些后端重定向指针后读错地址。

多线程场景下这里还有一个细节。16 个线程不会在同一微秒结束，跑得快的线程如果立刻启动 `VerifyReadback()`，重读 I/O 就会和还没跑完的线程抢带宽，污染它们的计时。我在 `concurrent_load` 里补了一道 `timer_stopped` latch，所有工作线程等主线程停表之后再统一开始校验。

最后是补齐 `concurrent_load` 对 `--verify`、`--verify_rate` 和 `CheckVerification()` 的接线，让校验失败时能正确返回非零退出码并响应 `--fail_fast`。

## 用 fio 交叉对照，把 PR 证据写扎实

改完性能基准工具，最怕只贴一句「我觉得现在对了」。提交 PR 前，我在同一台机器上把修改前和修改后的二进制交替各跑了 3 轮取中位数，配置为 Bucket 后端、128 KiB 值大小、batch 32、每线程 200 个 batch，并在每轮冷读前通过 `--cache_mode=drop_cache_external` 清空页缓存。同时用 `fio` 的 `randread` 128k 冷读做外部参照，结果如下。

| 线程数 | 修复前上报 MB/s | 修复前实测字节/墙钟 | 修复后上报 MB/s | fio 128k 冷读 MB/s |
| --- | --- | --- | --- | --- |
| 1 | 569 | 457 | 510 | 529 |
| 2 | 594 | 964 | 1054 | 1069 |
| 4 | 629 | 2105 | 2221 | 2756 |
| 8 | 575 | 3951 | 4005 | 3816 |
| 16 | 315 | 4429 | 4404 | 4330 |

表格摆出来，结论不需要多解释。修复后上报吞吐和墙钟实测吻合，从 1 线程 510 MB/s 一路扩展到 16 线程 4404 MB/s，紧贴 `fio` 的 4330 MB/s。单线程冷读 `load` 的墙钟耗时也因为校验移出计时区，从 4.16 秒降到 3.59 秒。

## 提 PR 时写给审稿人的几句实话

除了贴对照数据，我在 PR 描述里专门单列了一节「审稿人需要知道的行为变化」，把三件可能影响现有习惯的副作用提前说清楚。

- 校验现在核对的是第二次重读的数据，不是计时读当次返回的缓冲区，能抓出落盘写错，但抓不到只在单次读取时偶发的瞬态错误。
- `load` 配合 `--fail_fast` 原来遇到第一个坏 key 就中断，现在会在 readback 阶段结束后以相同错误和退出码终止。
- 单线程 `offload` 的墙钟吞吐会把两次操作之间的 `FillBuffer` 和请求组装算进去，大约占墙钟的 15%，但原有的框架开销告警会正常触发，同时 `Busy rate` 依然给出纯后端数字。

把权衡和边界提前摊在桌面上，审稿人不用自己猜你漏了什么，沟通成本低很多，这个 PR 也很顺利就合并进了主干。
