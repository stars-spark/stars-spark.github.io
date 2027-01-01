---
title: "从多级电磁炮到 Jetson Nano，中学时期的三次硬件折腾记录"
date: 2027-01-01T17:10:00+08:00
draft: false
tags: ["hardware", "coilgun", "esp32", "jetson-nano", "maker"]
cover: "/images/early-hardware/reuleaux-balanced-night.jpg"
summary: "整理了一批压箱底的照片和视频，记录 2021 年中考暑假到高二期间独立完成的三个小项目，分别是六级光电触发电磁炮、莱洛三角形动量轮自平衡机器人复刻，以及用 Jetson Nano 搭建的 QQ 聊天机器人家庭网关。"
---

翻旧相册时翻出一个压缩包，里面存着 2021 年中考结束到高中前两年拍下的照片和几段短视频。那时候还没有接触大模型推理，也不懂什么是系统架构，只是单纯喜欢把元器件买回来焊通、上电、调参数，看一块静止的电路板真正动起来。

这些记录原本散落在手机里，趁着这次整理，按时间顺序挑了十几张代表性的照片和两段测试录像归档到博客里，留个念想。

## 2021 年中考暑假，搭建六级光电触发电磁炮

中考结束后的那个七月，我花了一个多星期在家里拼出了一台六级电磁炮。整套结构说起来并不复杂，前端用一块 ZVS 高压升压模块给六组高压电解电容充电，每级电容对应一段绕制在炮管上的加速线圈，级间通过红外光电门检测铁质弹丸经过的瞬间，再触发下一级可控硅导通放电。

刚开始搭电路时走线很乱，六组电容、充放电开关、光电门和升压板全摊在地板上，每一级单独测试没问题，一并到同一条母线上就容易互相干扰。

![早期飞线阶段的多级线圈与电容排布](/images/early-hardware/coilgun-early-wiring.jpg)

高压电容并联充电时，各级的电压爬升并不同步。为了避免某一级提前过充或后级电压不足，我给每一级都接了独立的三位数码管电压表，通电后能实时看到各级电容充到 220 V 至 280 V 区间。高压电路必须谨慎对待，后来专门在输入端串了一枚小型空气开关做总断路保护，每次调试完都会确认泄放干净再动烙铁。

![通电充电时数码管显示各级电容电压达到 223 V 与 283 V](/images/early-hardware/coilgun-voltage-meters.jpg)

把电源线和信号线重新梳理捆扎后，整排六级结构总算有了样子。六块电压表沿着炮身排成一列，前方是 ZVS 升压模块和金属弹丸，总控电源走空气开关接入。

![重新理线后的六级电磁炮完整俯拍](/images/early-hardware/coilgun-assembled.jpg)

![六路电压表阵列、ZVS 升压模块与炮管前端特写](/images/early-hardware/coilgun-front-detail.jpg)

下面两段视频是当时留在手机里的实拍。第一段记录了合上空气开关后，各级电容开始升压充电、数码管依次点亮的过程，第二段是单独测试 ZVS 升压与继电器开关的响应。

<video controls preload="metadata" playsinline style="width:100%;max-width:720px;border-radius:10px;display:block;margin:1.25rem auto;">
  <source src="/images/early-hardware/coilgun-poweron.mp4" type="video/mp4">
</video>

<video controls preload="metadata" playsinline style="width:100%;max-width:720px;border-radius:10px;display:block;margin:1.25rem auto;">
  <source src="/images/early-hardware/coilgun-zvs-test.mp4" type="video/mp4">
</video>

## 2022 年高一暑假，复刻莱洛三角形自平衡机器人

高一暑假在 B 站看到莱洛三角形动量轮自平衡机器人的开源方案，觉得靠单个动量轮的反作用力矩就能让三角形沿着一个顶点稳稳立在桌上，原理很迷人，于是对照 BOM 清单去立创商城配齐了元器件，决定自己从零焊一套。

![开工前铺满切割垫的立创商城元器件物料](/images/early-hardware/reuleaux-bom.jpg)

那段时间白天写作业，晚上在书桌腾出一块地方焊板子。翻到一张把 ESP32-WROOM-32 模组随手放在化学热化学方程式习题册上的照片，倒是很真实地还原了当时的状态。

![高中化学练习册上的 ESP32-WROOM-32 模组](/images/early-hardware/reuleaux-esp32-chem.jpg)

主控和驱动集成在两块莱洛三角形 PCB 上，大量 0603 封装阻容、电源芯片和姿态传感器需要贴片焊接。先把锡膏点好、元器件归位，再用加热台回流，最后对照原理图逐个补焊连锡的引脚，两块板子总算顺利上电点亮。

![完成贴片焊接的双面莱洛三角形 PCB](/images/early-hardware/reuleaux-pcb-solder.jpg)

机械结构部分用铜柱把两层三角形电路板固定起来，中间夹装无刷电机与金属动量轮。从侧面看，重心位置、动量轮同轴度以及外壳间隙都会直接影响最后的平衡裕度。

![动量轮无刷电机与铜柱双层装配侧视图](/images/early-hardware/reuleaux-side-motor.jpg)

硬件装好只是第一步，真正花时间的是调参。烧录完固件后连上 Wi-Fi 上位机，盯着实时回传的倾角、角速度和电机转速曲线，一点一点调整串级 PID 参数。倾角环给大了机身会高频抖动，速度环阻尼不够又会慢慢漂移倒下，反复试了几个晚上才把曲线拉平。

![通过 Wi-Fi 上位机观察姿态波形并整定 PID 参数](/images/early-hardware/reuleaux-pid-tuning.jpg)

参数收敛之后，把机器人轻轻扶到单个顶点上松手，动量轮微调转速抵消倾覆力矩，三角形便稳稳立在了桌面上。关掉台灯后，板载的环形 RGB 灯带透出光晕，那一刻觉得前面熬的几个通宵都很值。

![白天桌面上的单顶点自平衡状态](/images/early-hardware/reuleaux-balanced-day.jpg)

![暗光环境下点亮环形灯带并保持自平衡的莱洛三角形](/images/early-hardware/reuleaux-balanced-night.jpg)

## 2022 年高一至高二，用 Jetson Nano 搭建 QQ 机器人网关

同样是在高一到高二那段时间，手头多了一块 NVIDIA Jetson Nano 开发板。它自带四核 ARM 处理器、千兆网口和被动大散热片，功耗只有几瓦，正好适合拿来当一台全天候运行的家庭微型服务器。

![接线调试中的 Jetson Nano 开发板与散热模组](/images/early-hardware/jetson-board.jpg)

我在上面装了 Ubuntu 系统，用 Mirai Console Loader 部署了一套 QQ 聊天机器人网关。底层通过 `mirai-core` 维持协议会话，再挂上 `mirai-api-http` 对外暴露 HTTP 和 WebSocket 接口，上层按需加载 `chat-command`、`meme-helper`、图灵对话和群管理插件。那时候第一次真正在 Linux 终端里处理依赖校验、插件版本冲突和权限树配置，虽然过程里踩过不少报错，但查日志、改配置、重启验证这套排障习惯就是那会儿慢慢养成的。

![Jetson Nano 上通过 mcl 校验并启动 Mirai Console 与各模块](/images/early-hardware/jetson-mirai-mcl.jpg)

![终端中配置 Mirai 插件权限树与群指令](/images/early-hardware/jetson-mirai-perms.jpg)

服务跑稳之后，我把 Jetson Nano 直接架在台式机机箱顶部，插上网线和独立电源，拔掉显示器，平时只靠 SSH 远程登录维护。那也是我第一次体会到有一台 24 小时在线的 Linux 节点可以随时调度和折腾的乐趣。

![摆在台式机机箱顶部全天候挂机运行的 Jetson Nano 网关](/images/early-hardware/jetson-home-server.jpg)

## 写在最后

回看这三段经历，从强电高压的电磁炮，到嵌入式机电控制的莱洛三角形，再到常驻运行的 Linux 边缘网关，当时并没有什么长远规划，纯粹是被好奇心推着往前走。现在大学里做大模型推理系统和底层性能调试，工具链换了一茬又一茬，可面对一个未知系统时拆解电路、看日志波形、一步步定位根因的手感，其实和中学那几年一脉相承。
