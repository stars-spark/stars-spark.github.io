---
title: "2022 折腾记录，用 Jetson Nano 搭建 24 小时 QQ 聊天机器人网关"
date: 2022-07-21T22:00:00+08:00
draft: false
tags: ["jetson-nano", "linux", "self-hosting", "mirai", "maker"]
cover: "/images/early-hardware/jetson-board.jpg"
summary: "记录 2022 年高一至高二期间把 NVIDIA Jetson Nano 改成全天候家庭微服务器的经历，在 Ubuntu 上部署 Mirai Console Loader 与 HTTP API 网关，并通过 SSH 无头维护。"
---

2022 年高一到高二那段时间，手头多了一块 NVIDIA Jetson Nano 开发板。它自带四核 ARM 处理器、千兆网口和一大块被动散热片，满载功耗也只有几瓦，正好适合拿来当一台 24 小时开机的家庭微型服务器。

![接线调试中的 Jetson Nano 开发板与散热模组](/images/early-hardware/jetson-board.jpg)

## 在 Ubuntu 上部署 Mirai 协议网关

我在板子上刷好 Ubuntu 系统，基于 2022 年当时主流的 Mirai 开源生态部署了一套 QQ 聊天机器人网关。整套服务主要由三个开源项目拼起来，对应终端截图里实际跑着的版本。

- 协议核心与控制台使用 [mamoe/mirai](https://github.com/mamoe/mirai)，当时实测版本为 `v2.12.0`。
- 依赖拉取与插件管理使用 [iTXTech/mirai-console-loader](https://github.com/iTXTech/mirai-console-loader)，对应 `mcl v2.1.0`。
- 对外暴露 HTTP 与 WebSocket 接口使用 [project-mirai/mirai-api-http](https://github.com/project-mirai/mirai-api-http)，当时部署的是 `v2.5.2`。

在这套网关上层，再按需加载 `chat-command`、`meme-helper`、对话机器人和群管理插件。

那时候第一次在 Linux 终端里系统地处理依赖校验失败、插件版本不兼容和启动报错。每次看到红字堆栈，就顺着版本号和日志去翻文档、删掉损坏的 jar 包重新拉取，这套查日志、改配置、重启验证的排障习惯就是那会儿慢慢养成的。

![Jetson Nano 上通过 mcl 校验并启动 Mirai Console 与各模块](/images/early-hardware/jetson-mirai-mcl.jpg)

## 配置权限树与群指令

插件跑起来之后，还需要用 `permission` 命令给不同群组和指令节点分配权限，避免非管理员误触发敏感操作。把常用插件的权限树理顺并测试通过后，整套网关就基本稳定了。

![终端中配置 Mirai 插件权限树与群指令](/images/early-hardware/jetson-mirai-perms.jpg)

## 拔掉显示器，架在机箱顶上全天候运行

服务稳定下来之后，我把 Jetson Nano 直接架在台式机机箱顶部，插好网线和独立电源，拔掉显示器，平时只靠 SSH 远程登录看日志和更新插件。那也是我第一次体会到有一台常驻在线的 Linux 节点可以随时调度和折腾的乐趣。

![摆在台式机机箱顶部全天候挂机运行的 Jetson Nano 网关](/images/early-hardware/jetson-home-server.jpg)
