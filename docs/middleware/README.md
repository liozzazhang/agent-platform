# 中间件学习笔记

这里是开发前对几个中间件的学习记录，按「先讲通用原理，再讲在本项目中的用法」组织。每篇的最后一节「在本项目中的使用」先留空，讨论到对应业务时再补充。

## 目录

| 文档 | 内容 | 状态 |
| --- | --- | --- |
| [01 消息模型基础](01-messaging-basics.md) | 消息与队列的区别；队列、发布订阅、日志流三种模型；Redis、RabbitMQ、Kafka、SQS、NATS 怎么对应 | 已完成 |
| [02 NATS](02-nats.md) | 协议、subject、核心 NATS 的三种通信模式；JetStream 的 stream、发布确认、consumer、投递方式、起点、确认与重投、投递保证 | 已完成，多副本与 KV 待学习 |
| [03 Temporal](03-temporal.md) | 持久化执行的概念；和「类 + 文件 + 锁」自己实现的对比；Workflow 与 Activity 的划分、确定性、幂等与声明式；服务端组件与一次执行的流转；Signal、Query、Update | 逐项细讲进行中，下一题是定时器、子 Workflow、continue-as-new |
| [04 可观测性](04-observability.md) | OpenTelemetry、structlog 与 Telegraf、exporter、Prometheus、Grafana 的分工 | 已完成 |
| [05 SSE](05-sse.md) | SSE 是什么；和轮询、WebSocket 的区别；断线重连；「持久化主路 + 实时旁路」模式 | 已完成 |
| 06 锁 | 以 Python 为主，对照 Go、Java：进程内的锁、文件锁、数据库锁、分布式锁，以及 Temporal Workflow ID 的唯一性 | 待写 |
| [07 PostgreSQL](07-postgresql.md) | 为什么新项目多选 PostgreSQL；和 MySQL 逐项对比（严格校验、CHECK、事务内 DDL、JSONB、部分索引、MVCC、原子扣减）；其他关系型数据库 | 已完成，示例待本地实测 |
| [08 Python 并发](08-python-concurrency.md) | 进程、线程、协程；内核调度；GIL；asyncio 事件循环与 Future；线程池；对照 Go 和 Java | 已完成 |

建议阅读顺序：01 → 02 → 03，04 和 05 可以单独看。

## 选型时的一个总原则

Temporal 和 NATS 不是固定搭配，两者解决的问题完全不同：

| | 解决什么问题 | 常见搭配 |
| --- | --- | --- |
| Temporal | 多步骤业务流程的可靠执行：状态、重试、超时、等待、恢复 | 单独使用，或配 Kafka、Redis |
| NATS | 消息传递：实时转发、广播、请求应答、持久化的流 | 单独使用，或配各种微服务 |

真正的原则是：**把「业务流程的持久状态」和「临时数据或广播数据的传输」分开。** Temporal 不适合做实时推送（每条消息都会进执行历史），NATS 不适合管理多步骤流程的状态（需要自己用数据库实现）。两类需求都有，才两个都用。

同类产品：

- 持久化执行：Cadence（Temporal 的前身）、Restate、DBOS、Inngest、AWS Step Functions、Azure Durable Functions。
- 消息：Kafka、Redis、RabbitMQ。

## 术语约定

| 术语 | 本笔记中的含义 |
| --- | --- |
| 消息 | 被传递的一份数据 |
| 订阅方、业务程序 | 真正处理消息的程序 |
| consumer | 专指 JetStream 在服务端保存的读取进度对象，保留英文，避免和「订阅方」混淆 |
| 主路、旁路 | 见 [05 SSE](05-sse.md#四持久化主路--实时旁路) |
