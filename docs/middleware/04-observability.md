# 04 可观测性：OpenTelemetry、structlog 与常见监控组件

[返回目录](README.md)

## 一、它们不是二选一，而是一条流水线上的不同环节

```text
产生数据（在业务代码里）      收集与转发                 存储                    查看
OTel SDK：trace、metric  ──►  OTel Collector    ──►  Prometheus（指标）  ──►  Grafana、Kibana
structlog：JSON 日志     ──►  或 Telegraf        ──►  Tempo/Jaeger（链路）
                              Fluent Bit 等      ──►  Loki/ES（日志）
```

| 组件 | 在流水线中的位置 | 作用 |
| --- | --- | --- |
| OpenTelemetry SDK | 产生数据 | 装进业务服务里的库，产生 trace、指标，并把 trace ID 在服务之间传递 |
| structlog | 产生数据 | Python 日志库，从一开始就输出 JSON |
| OTel Collector、Telegraf | 收集与转发 | 接收、处理、转发监控数据的 agent |
| exporter（node_exporter 等） | 产生数据 | 从外部采集主机、中间件的现成统计数据 |
| Prometheus | 存储 | 指标时序数据库，用 PromQL 查询 |
| Jaeger、Tempo | 存储与查看 | trace 的存储和查看界面 |
| Grafana | 查看 | 看板 |

## 二、OpenTelemetry SDK 和 Telegraf、exporter 的区别

### Telegraf 和 exporter：从外部看

node_exporter、mysqld_exporter 以及 Telegraf 的各种输入插件，采集的都是现成的统计数据：主机的 CPU 和内存、数据库的连接数、某个接口的 QPS 和 p99 延迟。

它们能告诉你「某个服务的 p99 延迟从 3 秒升到了 30 秒」，但说不清是哪个请求慢、慢在哪一步，因为它们看不到应用内部的业务逻辑。

### OTel SDK：在代码内部埋点

OTel SDK 是装进业务服务里的 Python 库，主要做三件事：

**1. trace（链路追踪）：** 记录一个请求在各个服务里每一步花了多少时间，串成一棵树：

```text
请求 r_123                                 总计 41.2s
├─ api  POST /orders                       12ms
├─ worker  处理订单
│  ├─ 调用支付服务                          8.1s
│  │   └─ HTTP POST 支付网关                8.0s
│  ├─ 查询库存                              0.8s
│  └─ 调用风控服务                         31.9s   ← 慢在这里
```

**2. 上下文传播：** 服务 A 调服务 B 时，SDK 自动在请求头里带上 `traceparent`（trace 的 ID），跨服务的步骤就能拼到同一棵树上。HTTP、消息队列、Temporal 都支持这种传递。

**3. 应用指标：** 业务相关的指标，例如「每种支付方式的调用延迟」。作用相当于 `prometheus_client` 库，只是输出格式和厂商无关。

大部分埋点不用手写：FastAPI、httpx、SQLAlchemy 都有自动插桩包，Temporal SDK 自带 OTel 拦截器。需要手写的只有业务上的关键步骤：

```python
tracer = trace.get_tracer("orders")

with tracer.start_as_current_span("payment.charge", attributes={"order.id": order_id}):
    resp = await payment_client.charge(order)
```

### 对应关系

| 常见的监控体系 | OpenTelemetry 中对应的部分 |
| --- | --- |
| Telegraf（采集、处理、转发的 agent） | OTel Collector |
| node_exporter、mysqld_exporter 等 | Collector 的 receiver，也可以继续用现有 exporter |
| 应用里的 `prometheus_client` | OTel SDK 的指标部分 |
| 没有对应 | OTel SDK 的 trace 和上下文传播 |

所以 Telegraf 最接近的是 OTel Collector，而不是 SDK。

### 和已有监控体系怎么配合

- **基础设施监控照旧：** 数据库、消息中间件、主机、K8s 继续用 Telegraf 和 exporter。
- **应用指标：** OTel SDK 可以开一个 `/metrics` 接口给 Telegraf 抓取，也可以用 OTLP 协议推给 Telegraf（它有 `opentelemetry` 输入插件），不一定要部署 OTel Collector。
- **trace 是新增的：** 需要一个存储和查看界面，例如 Jaeger。Jaeger 可以用 ES 做存储后端。

### OTel 的好处

OTel 是厂商中立的标准，包括 SDK、OTLP 传输协议和 Collector。代码只依赖 OTel，以后后端选 Grafana 全家桶、Datadog 还是其他平台，只改 Collector 配置，不改代码。

## 三、structlog

structlog 不读也不转换日志文件，它是在代码里写日志用的库，日志一产生就是 JSON：

```text
# 传统日志：ES 需要用 grok 正则拆字段，格式一变就解析失败
2026-11-24 14:20:01 INFO payment done for order 881 in 8.1s

# structlog 输出：每条日志就是一个带字段的 JSON 对象
{"ts":"2026-11-24T06:20:01Z","level":"info","event":"payment.done","order_id":881,"duration_ms":8100,"trace_id":"4bf92f35..."}
```

```python
log = structlog.get_logger().bind(order_id=order_id, tenant=tenant)
log.info("payment.done", duration_ms=8100)       # 自动带上 order_id 和 tenant
```

送到 ES 的完整链路：

```text
structlog（在代码里）──► stdout ──► Fluent Bit / Filebeat（节点上的日志采集器）──► ES ──► Kibana
```

- 容器里一般不写日志文件，而是写到 stdout，由节点上的采集器读取并发送。
- ES 收到的已经是 JSON，不用再写解析规则，字段可以直接查询。
- 每条日志带着 `trace_id`，在 Kibana 里看到一条报错，可以用它跳到 Jaeger 看完整链路，反过来也一样。

**为什么日志不也用 OTel：** 截至 2026 年下半年，OTel Python 的日志 SDK 仍是 Development 状态，还在做破坏性变更；trace 和指标早已 Stable。所以日志用 structlog 写 stdout，并注入 `trace_id` 来关联。

## 四、三者分工

| | 管什么 |
| --- | --- |
| Telegraf 和 exporter | 基础设施和中间件的指标 |
| OTel SDK | 业务服务内部的 trace 和业务指标，重点是 trace |
| structlog | 业务服务的结构化日志，经由日志采集链路进入 ES |

一个边界：**和钱有关的数字不要用监控指标来算。** 指标会采样、计数器会重置，只适合看趋势。计费要从数据库里的明细账本计算。

## 五、在本项目中的使用

待补充。
