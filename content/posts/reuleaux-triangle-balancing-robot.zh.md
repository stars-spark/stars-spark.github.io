---
title: "2022 高一暑假复刻，莱洛三角形动量轮自平衡机器人"
date: 2022-07-20T22:00:00+08:00
draft: false
tags: ["hardware", "esp32", "pid-control", "robotics", "maker"]
cover: "/images/early-hardware/reuleaux-balanced-night.jpg"
summary: "记录 2022 年高一暑假从零复刻莱洛三角形动量轮自平衡机器人的全过程，涵盖立创商城配单、双面贴片 PCB 回流焊、无刷电机机械装配，以及通过 Wi-Fi 上位机整定串级 PID 参数。"
---

2022 年高一暑假在 B 站看到「45°大佬」开源的莱洛三角形动量轮自平衡机器人方案，觉得靠单个动量轮的反作用力矩就能让三角形沿着一个顶点稳稳立在桌上，原理很迷人。于是对照立创开源广场上的 BOM 清单配齐元器件，决定自己从零焊一套。

本次复刻参考的开源资料均来自 2022 年同期的开源硬件与固件项目。

- 原理图与 PCB 工程来自立创开源硬件平台 [45coll 开源主页](https://oshwhub.com/45coll) 的自平衡莱洛三角形工程。
- 下位机控制固件与调参上位机参考 [coll45/foc](https://gitee.com/coll45/foc)。
- 底层无刷电机驱动基于 [simplefoc/Arduino-FOC](https://github.com/simplefoc/Arduino-FOC)。

## 物料配单与书桌上的贴片焊接

元器件寄到后铺满了一整张切割垫。那段时间白天写暑假作业，晚上在书桌腾出一块地方焊板子。翻到一张把 ESP32-WROOM-32 模组随手放在化学热化学方程式习题册上的照片，很真实地还原了当时的状态。

![开工前铺满切割垫的立创商城元器件物料](/images/early-hardware/reuleaux-bom.jpg)

![高中化学练习册上的 ESP32-WROOM-32 模组](/images/early-hardware/reuleaux-esp32-chem.jpg)

主控、姿态传感器和电机驱动集成在两块莱洛三角形 PCB 上，板面上有大量 0603 封装阻容和细间距芯片。先把锡膏点好、元器件逐个归位，再用加热台回流焊，最后对照原理图排查并补焊连锡的引脚，两块板子总算顺利上电。

![完成贴片焊接的双面莱洛三角形 PCB](/images/early-hardware/reuleaux-pcb-solder.jpg)

## 动量轮装配与机械同轴度

机械结构用铜柱把两层三角形电路板固定起来，中间夹装无刷电机与金属动量轮。从侧面看，整机重心位置、动量轮同轴度以及外壳间隙都会直接影响最后的平衡裕度，稍微偏心就会在高速加减速时引入额外抖动。

![动量轮无刷电机与铜柱双层装配侧视图](/images/early-hardware/reuleaux-side-motor.jpg)

## Wi-Fi 上位机调参与单顶点自平衡

硬件装好只是第一步，真正花时间的是控制参数整定。烧录完基于 SimpleFOC 的固件后连上 Wi-Fi 上位机，盯着实时回传的倾角、角速度和电机转速波形，一点一点调 LQR 状态反馈增益、速度环 PI 参数以及摇摆起立电压。倾角反馈给大了机身会高频抖动，速度环阻尼不够又会慢慢漂移倒下，反复试了几个晚上才把曲线拉平。

![通过 Wi-Fi 上位机观察姿态波形并整定 LQR 与速度环参数](/images/early-hardware/reuleaux-pid-tuning.jpg)

参数收敛之后，把机器人轻轻扶到单个顶点上松手，动量轮微调转速抵消倾覆力矩，三角形便稳稳立在了桌面上。关掉台灯后，板载的环形 RGB 灯带透出光晕，那一刻觉得前面熬的几个通宵都很值。

![白天桌面上的单顶点自平衡状态](/images/early-hardware/reuleaux-balanced-day.jpg)

![暗光环境下点亮环形灯带并保持自平衡的莱洛三角形](/images/early-hardware/reuleaux-balanced-night.jpg)
