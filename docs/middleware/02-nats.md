# 02 NATS

[返回目录](README.md)

NATS 是一个轻量的消息系统。核心 NATS 只做「按地址实时转发」，不存消息；JetStream 是内置的持久化层，开启后消息可以落盘、确认和回放。

## 一、整体结构

```text
┌──────────────────────────────────────────────────────┐
│ KV 存储 · 对象存储        （建在 JetStream 之上）         │
├──────────────────────────────────────────────────────┤
│ JetStream：stream（存消息）+ consumer（记录读取进度）     │
├──────────────────────────────────────────────────────┤
│ 核心 NATS：subject 路由；发布订阅、队列组、请求应答          │
├──────────────────────────────────────────────────────┤
│ 连接与协议：TCP、TLS、文本协议、认证、账户隔离              │
└──────────────────────────────────────────────────────┘
          全部在一个 nats-server 二进制文件里（Go 语言编写，约 20MB）
```

## 二、连接与协议

客户端通过 TCP 连接服务端的 4222 端口。协议是纯文本的，用 telnet 或 `nc` 就能直接对话：

```text
← INFO {"server_id":"...","version":"2.x","max_payload":1048576,...}   服务端先介绍自己
→ CONNECT {"verbose":false}                                             客户端登录
→ SUB orders.created 1                                                  订阅，1 是订阅编号 sid
→ PUB orders.created 5                                                  发布 5 字节到 orders.created
→ hello
← MSG orders.created 1 5                                                收到消息：subject、sid、长度
← hello
← PING                                                                  服务端心跳
→ PONG
```

### 三条核心命令的格式

```text
SUB   <subject> [队列组名] <sid>                 订阅
PUB   <subject> [回复地址] <正文字节数>            发布，下一行是正文
MSG   <subject> <sid> [回复地址] <正文字节数>      服务端投递给订阅者，下一行是正文
```

`SUB` 里的数字是订阅编号（sid），`PUB` 里的数字是正文的字节数，两者含义完全不同。

### 命令的方向

| 方向 | 命令 |
| --- | --- |
| 客户端 → 服务端 | `CONNECT`、`PUB`、`HPUB`（带消息头的发布）、`SUB`、`UNSUB` |
| 服务端 → 客户端 | `INFO`、`MSG`、`HMSG`（带消息头的投递）、`+OK`、`-ERR` |
| 双向 | `PING`、`PONG`（心跳） |

- **只有客户端会发 `PUB`**，服务端从来不发。
- **`MSG` 由服务端自动发出。** 每当有 `PUB` 到达，服务端就自动查订阅表、给每个匹配的订阅发 `MSG`。订阅者不用轮询，消息顺着它早就建立好的 TCP 连接推过去。

### sid：订阅编号

- 由客户端自己编号，只在这一条连接内有效。每条连接都可以从 1 开始，唯一的要求是同一条连接里不重复。
- 服务端把「哪条连接的几号订阅」记进订阅表，投递时把 sid 原样带回去，`UNSUB 1` 时也靠它找到要删的那一行。服务端不关心它的具体值。
- 客户端库收到 `MSG` 后，按 sid 调用对应的回调函数。写代码时看不到 sid，库会自动分配。

同一条连接可以对同一个 subject 订阅两次，两个订阅各收一份：

```text
→ SUB orders.created 1
→ SUB orders.created 2
→ PUB orders.created 5
→ hello
← MSG orders.created 1 5      ← 投递给 1 号订阅
← hello
← MSG orders.created 2 5      ← 同一条消息，复制一份投递给 2 号订阅
← hello
```

```python
await nc.subscribe("orders.created", cb=handle_a)   # 库内部分配 sid 1
await nc.subscribe("orders.created", cb=handle_b)   # 库内部分配 sid 2
await nc.publish("orders.created", b"hello")        # handle_a 和 handle_b 都会被调用
```

### 其他要点

- **消息组成：** subject 加正文，还可以带消息头（用法和 HTTP 头一样）。
- **单条大小：** 默认最大 1MB，可以调大。官方建议消息保持小巧，大文件放对象存储，消息里只传引用。
- **自动重连：** 服务端会在 `INFO` 里告诉客户端集群中其他节点的地址。连接断开后，客户端自动重连到其他节点。
- **慢消费者：** 服务端为每个连接维护一个发送缓冲区。客户端处理太慢、缓冲区满了，服务端会主动断开它。宁可牺牲一个慢的客户端，也要保护服务端和其他客户端。

## 三、subject：消息的地址

subject 是用点分层的字符串，例如 `orders.eu.created`。

### subject 不是容器

subject 只是写在消息上的一个地址字符串，就像信封上的收件地址。服务端里没有一个叫 `orders.created` 的「盒子」来装消息。

| | Kafka 的 topic | NATS 的 subject |
| --- | --- | --- |
| 要不要先创建 | 要 | 不用，发布时随便写 |
| 本身存不存消息 | 存，写进 topic 的磁盘文件 | 不存，只是消息上的一段文字 |
| 没人订阅时发布 | 照样存进 topic，等以后有人来读 | 直接丢弃 |

### 通配符（只能用在订阅时）

| 订阅 | 能收到 | 收不到 |
| --- | --- | --- |
| `orders.eu.created` | 只有它自己 | — |
| `orders.*.created` | `orders.eu.created`、`orders.us.created` | `orders.eu.paid` |
| `orders.>` | `orders.eu.created`、`orders.us.paid.refund` | `orders`（`>` 至少匹配一层） |

- `*` 匹配恰好一层；
- `>` 匹配后面的一层或多层，只能放在最后。

命名建议从大到小分层，例如 `<领域>.<实体>.<动作>`，方便订阅方用通配符选择范围。

### 一条消息是怎么送到订阅者手里的

核心 NATS 的服务端像一个**没有仓库的分拣中心**：来一封信，看一眼地址，查登记簿，找出所有登记了这个地址的人，当场复印、每人塞一份；没人登记的信直接销毁。

服务端里真正长期存在的只有那本**登记簿**，也就是订阅表。`SUB` 加一行，`UNSUB` 或连接断开时删掉：

```text
subject 模式          登记的订阅
orders.created   →   [连接 C1 的 1 号, 连接 C1 的 2 号, 连接 C2 的 7 号]
orders.*         →   [连接 C3 的 1 号]
payments.>       →   [连接 C4 的 3 号]
```

发布 `hello` 的完整过程：

```text
① 发布者 C9 通过 TCP 发出：PUB orders.created 5\r\nhello\r\n

② 服务端读取 C9 的连接，解析出 subject = orders.created，正文 = hello
   正文暂时放在这个连接的内存缓冲区里

③ 拿 orders.created 查订阅表（查表结果有缓存，非常快），命中：
     orders.created → C1 的 1 号、C1 的 2 号、C2 的 7 号
     orders.*       → C3 的 1 号
   payments.> 不匹配，跳过

④ 为每个命中的订阅，在对应连接的发送缓冲区里写入一份：
     C1 ← MSG orders.created 1 5\r\nhello\r\n
     C1 ← MSG orders.created 2 5\r\nhello\r\n
     C2 ← MSG orders.created 7 5\r\nhello\r\n
     C3 ← MSG orders.created 1 5\r\nhello\r\n

⑤ 各个发送缓冲区写入对应的 TCP 连接，发送完毕后，缓冲区的内存就释放了
```

- `hello` 只在服务端的内存缓冲区里停留几微秒到几毫秒，从来不写磁盘。第 ③ 步一个都没命中，它在第 ② 步之后就被丢掉。
- 「发给多少订阅者」是在每条消息到达的那一刻计算的。订阅之前就发出的消息收不到，核心 NATS 不会补发。
- 这就是核心 NATS 快的原因（只查表、复制、发送），也是订阅者不在线就收不到的原因。

## 四、核心 NATS 的三种通信模式

三种模式用的是同一套投递机制（匹配到的订阅各收一份），只是规则不同。投递保证都是「最多一次」。

### 发布订阅（广播）

```text
            ┌──► 订阅者 A（orders.>）
发布者 ──────┼──► 订阅者 B（orders.*.created）
orders.eu.created
            └──► 订阅者 C（orders.eu.created）
```

所有匹配的订阅者各收到一份。这就是第三节讲的基础机制。

### 队列组（负载均衡）

订阅时多带一个组名。第 ③ 步命中同一组的多个订阅时，只挑其中一个投递（随机选）：

```text
                    ┌──► 组 workers 的成员 1   ┐
发布者 ─────────────┼──► 组 workers 的成员 2   ├ 每条消息只给其中一个
orders.created      │                         ┘
                    └──► 订阅者 X（不在组里）   ← 照样收到每一条
```

- 组不需要在服务端配置，成员订阅时带上同一个组名，组就形成了；扩容只要多启动几个成员。
- 组内是队列，组与组之间、组和普通订阅者之间仍然是广播。

### 请求应答（相当于 RPC）

```text
请求方                              nats-server                     应答方（订阅 svc.price）
  │ 1. 订阅一个专属收件箱 _INBOX.abc123                                 │
  │ 2. PUB svc.price，回复地址 = _INBOX.abc123 ────────────────────────► │
  │                                                                    │ 3. 处理请求
  │ ◄─────────────────────────────────────── 4. PUB _INBOX.abc123（结果）│
```

- 本质是两次普通的发布。收件箱是一个随机生成、只有请求方订阅的 subject。客户端库把这几步封装成一个 `request()` 调用。
- 应答方用队列组订阅，就是负载均衡的服务，不需要额外的服务发现或负载均衡器。
- 没有任何应答方在线时，服务端立刻返回「无人应答」（no responders），不用等到超时。
- 也可以让多个应答方都回复，请求方收集多份结果（scatter-gather）。

**顺序保证：** 同一个连接发到同一个 subject 的消息，按发送顺序送达。不同发布者之间没有全局顺序。

## 五、JetStream

核心 NATS 的局限：订阅者不在线消息就丢了；没法回放；无法确认对方真的处理完了。JetStream 解决这三点。

可以把 JetStream 想成**快递驿站**：统一代收快递，收件人不在就先存着，等他来取；取件要签字，没签字就重新通知。对应关系在各小节里逐一说明，第 9 小节有汇总。

### 1. JetStream 是什么，消息怎么进入 stream

**它不是另一个服务。** 它是 nats-server 内置的模块，启动时加上 `-js` 并指定存储目录就开启了。还是同一个进程、同一个 4222 端口、同一条客户端连接：

```bash
nats-server -js -sd /data/nats
```

**它像服务端内部一个「会存档的订阅者」。** 创建 stream 之后，订阅表里多了一类特殊条目：

```text
subject 模式          登记的订阅
orders.created   →   [连接 C1 的 1 号, 连接 C2 的 7 号]
orders.>         →   [stream ORDERS]          ← 服务端内部的条目，不是哪个客户端
```

发布同一条 `hello`，服务端查表命中三条：C1、C2 照常收到 `MSG`；stream ORDERS 把消息追加到存储里，编号为 1。所以：

- 发布方式完全不变，发布者甚至不需要知道有 stream 存在；
- 在线的普通订阅者照常实时收到，JetStream 不会把消息拦下来；
- 即使 C1、C2 都不在线，消息也已经存下了。

**stream 必须显式创建。** subject 不用创建，stream 是服务端里真实存在、会占用磁盘的资源：

```bash
nats stream add ORDERS --subjects "orders.>" --storage file
```

- 一个 stream 可以捕获多个 subject 模式，例如同时捕获 `orders.>` 和 `refunds.>`。
- 一个 subject 最多属于一个 stream，避免同一条消息被存两份、编号对不上。
- 创建命令本身也是通过 NATS 消息完成的：JetStream 的管理接口是一组以 `$JS.API.` 开头的 subject，用的是请求应答模式。

**存进去的消息长什么样。** stream 是一份按顺序追加的日志，它捕获的所有 subject 共用一套编号：

```text
stream ORDERS（捕获 orders.>）

序号   subject              时间                   消息头                 正文
1      orders.created       2026-11-25 12:30:01    —                      hello
2      orders.eu.paid       2026-11-25 12:30:02    Nats-Msg-Id: p-881     {"id": 881}
3      orders.created       2026-11-25 12:30:05    —                      world
```

- 序号从 1 开始单调递增，永不重复使用。第 1 条被删了，下一条也不会再用 1。
- 每条消息完整保存 subject、时间、消息头和正文。

**存在哪里：**

| 存储方式 | 特点 |
| --- | --- |
| `file` | 追加写入存储目录下的数据块文件。重启后数据还在，配合多副本，挂掉一个节点也不丢 |
| `memory` | 更快，但服务端重启就没了。适合短期、丢了也无所谓的数据 |

**怎么查看：**

```bash
nats stream info ORDERS     # 共几条消息、占多少空间、最早和最新的序号
nats stream get ORDERS 2    # 按序号直接取出第 2 条
```

驿站类比：stream 是驿站，`--subjects` 是代收的地址范围，序号是入库编号。快递员照常送货上门（实时推给在线订阅者），同时在驿站留一份存档。

### 2. 保留策略和容量限制

两类设置同时生效，哪个条件先满足就按哪个删除。

**容量限制：**

| 设置 | 含义 | 例子 |
| --- | --- | --- |
| `max_age` | 消息最长保留多久 | `7d` |
| `max_bytes` | 最多占多少空间 | `10GB` |
| `max_msgs` | 最多存多少条 | `1000000` |
| `max_msgs_per_subject` | 每个 subject 最多保留最近几条 | 设为 `1`：每个 subject 只留最新一条 |
| `max_msg_size` | 单条最大多少，超过就拒收 | `1MB` |

`max_msgs_per_subject = 1` 时，stream 就变成了「每个 key 的最新值」表。例如每个传感器往 `sensor.<id>.temp` 上报，stream 里只保留每个传感器的最新读数。KV 存储就是靠它实现的。

**存满了怎么办（`discard`）：**

| `discard` | 行为 | 适用场景 |
| --- | --- | --- |
| `old`（默认） | 删除最旧的消息腾位置 | 新数据比旧数据重要 |
| `new` | 拒收新消息，发布者收到错误 | 每条都必须处理，宁可让发布方暂停，也不能悄悄丢掉没处理的消息。相当于反压信号 |

**三种保留策略**（以一个 stream 上有 consumer A、B 为例）：

```text
limits（默认）：只看容量限制，读没读过都不影响
  消息 1 到达 → 存下；A 确认 → 保留；B 确认 → 保留；7 天后 → 删除

interest：所有 consumer 都确认过才删
  消息 1 到达 → 存下；A 确认 → 保留（B 还没确认）；B 确认 → 立即删除

workqueue：任意一个 consumer 确认就删
  消息 1 到达 → 存下；某个实例确认 → 立即删除
```

| 保留策略 | 什么时候删 | 对应的消息模型 | 驿站类比 |
| --- | --- | --- | --- |
| `limits` | 只按时间、容量、条数清理 | 日志流 | 按存放期限和货架容量清理，不管有没有人取过 |
| `interest` | 所有 consumer 都确认后 | 持久化的发布订阅 | 等所有登记过的收件人都取过，才清掉原件 |
| `workqueue` | 任意一个 consumer 确认后 | 持久化的队列 | 签收即取走 |

注意事项：

- `interest`：消息到达时一个 consumer 都没有，会被立即删除；某个 durable consumer 长期下线，它没确认的消息一直删不掉。通常还要配上 `max_age` 或 `max_bytes` 兜底。
- `workqueue`：多个 consumer 的过滤范围不能重叠。想提高处理能力，是让同一服务的多个实例共用一个 consumer，而不是多建 consumer。
- 保留策略要在创建时想清楚，换策略通常意味着重建 stream、迁移数据。
- 驿站有存放期限，所以 **JetStream 不适合做审计存档**。需要长期保存时，由一个订阅方读出来写进数据库。

**配置示例：**

```bash
# 日志流：保留 7 天，最多 10GB，满了删最旧的
nats stream add ORDERS --subjects "orders.>" --storage file \
  --retention limits --max-age 7d --max-bytes 10GB --discard old

# 任务队列：处理完就删；积压到 100 万条时拒收新任务
nats stream add JOBS --subjects "jobs.>" --storage file \
  --retention work --max-msgs 1000000 --discard new

# 最新值表：每个传感器只保留最新一条
nats stream add SENSORS --subjects "sensor.>" --storage file \
  --max-msgs-per-subject 1
```

### 3. 发布确认（PubAck）和去重

**普通 `PUB` 存没存上，发布者不知道。** 服务端重启、stream 满了、网络中断，消息都可能没存上。

**JetStream 发布用请求应答拿回执。** 客户端带上回复地址发布，服务端存好消息（多副本时要复制到多数副本）后，往回复地址发一张回执：

```text
→ SUB _INBOX.k3j 9
→ PUB orders.created _INBOX.k3j 5
→ hello
← MSG _INBOX.k3j 9 27
← {"stream":"ORDERS","seq":1}
```

**回执是默认就有的。** 服务端的规则是：消息被 stream 存下，且带了回复地址，就发回执。所以「要不要回执」取决于客户端用哪种方式发布：

```python
# 核心发布：不带回复地址。消息照样会被 stream 存下，但没有回执
await nc.publish("orders.created", b"hello")

# JetStream 发布：库自动带上回复地址、等待回执、解析成对象，失败时抛异常
ack = await js.publish("orders.created", b"hello")
print(ack.stream, ack.seq)        # ORDERS 2

# 手动请求应答：拿到的就是原始回执 JSON，说明 js.publish 本质就是一次请求应答
msg = await nc.request("orders.created", b"hello", timeout=2)
print(msg.data)                   # b'{"stream":"ORDERS","seq":3}'
```

stream 有个 `no_ack` 配置，默认 `false`。设为 `true` 后，这个 stream 不发回执，一般不用动。

**三种结果：**

| 结果 | 含义 | 怎么做 |
| --- | --- | --- |
| 收到回执 | 已存好，带着序号 | 成功 |
| 收到错误 | 明确失败：stream 满了被拒收；或「无人应答」，说明没有 stream 捕获这个 subject，多半是写错了 | 按错误类型处理 |
| 超时 | **不知道存没存上** | 只能重发 |

超时的三种可能：请求没到服务端（没存）；已经存好但回执丢了（已存）；leader 收到了但没来得及复制到多数副本就挂了（按没存处理）。发布者分不清，只能重发。如果实际是第二种，就会存成两份。

**去重：`Nats-Msg-Id`。** 发布时在消息头放一个消息 ID，stream 记住 `duplicate_window`（默认 2 分钟）内见过的 ID：

```text
12:00:00  发布 ID=order-881-created → 存下，序号 42
          回执丢了，发布者超时
12:00:05  重发 ID=order-881-created → 2 分钟内见过，不再存储，回执 {seq: 42, duplicate: true}
```

```python
try:
    ack = await js.publish("orders.created", b"hello", timeout=2,
                           headers={"Nats-Msg-Id": event_id})
except TimeoutError:
    ...   # 不知道存没存上：用同一个 Nats-Msg-Id 重试
except APIError as e:
    ...   # 明确失败：按错误处理
```

要点：

1. **ID 必须在第一次发送前就确定，重试时沿用同一个。** 每次重试都新生成 `uuid4()`，去重就完全失效。ID 应来自业务数据，或第一次生成后保存下来。
2. **超出去重窗口就不管用了。** 窗口要比可能的重试总时长更长，但也不能无限大（stream 要在内存里记住窗口内的 ID）。因此消费方通常还要按 ID 再去重一次兜底。
3. **去重只在同一个 stream 内有效。**

**带条件的写入（进阶）：** `Nats-Expected-Last-Subject-Sequence` 等消息头表示「只有某个 subject 的最后一条还是第 N 条时才写入」。两个写入方同时修改同一个 subject 时，后到的会被拒绝，需要重新读取最新值再决定。KV 存储的「比较后写入」就是这样实现的。

**性能提示：** 逐条等回执，每条要等一个来回（约几毫秒）。需要高吞吐时，用客户端的异步发布：先连续发出一批，再统一检查回执。

驿站类比：PubAck 是签收回执，上面写着入库编号；`Nats-Msg-Id` 是运单号，驿站记得最近 2 分钟收过的运单号，同一个运单号再送来只回复「已经收过了，编号 42」。

### 4. consumer

**consumer 是挂在某个 stream 上、存在服务端的「读取进度记录」。** 读进度、确认状态、重发次数如果由客户端自己记，客户端一崩溃就全丢了，多个实例之间还要协调。JetStream 把这些状态放到服务端保管。应用持续读 stream，总是通过某个 consumer。

**它和其他产品里的「consumer」不是一回事。** JetStream 的 consumer 不是处理消息的业务程序，而是服务端保存的读取进度和投递规则：

- 店长是 JetStream 服务端本身，负责按规则投递、计时、重发；
- consumer 是店长手里的收件人档案：要哪些地址的件、取到第几号、哪几件拿走还没签字、多久没签字就重新通知；
- 业务程序是真正来取件、拆包裹干活的人。

| 角色 | Kafka | RabbitMQ | NATS JetStream |
| --- | --- | --- | --- |
| 处理消息的业务程序 | consumer | consumer | 订阅者、客户端 |
| 服务端保存的读取进度 | consumer group 提交的 offset | queue 本身 | **consumer** |
| 消息存在哪 | topic | queue（每个队列各存一份） | stream（只存一份） |

JetStream 的 consumer 最接近 Kafka 的 consumer group。

**consumer 里存了什么：** 配置（读哪些 subject、从哪里开始读、要不要确认、多久没确认就重发）和状态：

```text
stream ORDERS:   [1] [2] [3] [4] [5] [6] [7] [8]

consumer billing 的状态：
  确认水位       = 3        1～3 全部确认完了
  已投递到       = 6        4、5、6 已经发给应用
  等待确认       = {4, 6}   5 已经确认，4 和 6 还没有
  还没投递       = 2 条     7、8
```

用 `nats consumer info ORDERS billing` 查看。排障时最常看：还没投递的条数持续增长（处理跟不上）；等待确认的条数一直不降（拿了消息却没确认）。

**consumer 不复制消息。** 消息在 stream 里只存一份，consumer 只是指针加状态。一个 stream 上挂几十个 consumer，额外占用的只是那点状态。

**一个 stream，多个 consumer，彼此独立：**

```text
                       ┌── consumer billing   （读 orders.>，读到第 6 条）
stream ORDERS ─────────┼── consumer audit     （读 orders.>，读到第 8 条）
                       └── consumer eu-report（只读 orders.eu.>，读到第 2 条）
```

consumer 可以只读 stream 的一部分 subject（过滤条件），其他消息会被它跳过。

**consumer 的几个维度，彼此独立、可以自由组合：**

| 维度 | 选项 | 小节 |
| --- | --- | --- |
| 生命周期 | durable / ephemeral | 本小节 |
| 投递方式 | pull / push | 第 5 小节 |
| 从哪里开始读 | all / new / last / … | 第 6 小节 |
| 确认方式 | none / explicit / all | 第 7 小节 |
| 读取范围 | 过滤 subject | 本小节 |

常见组合：durable + pull + 逐条确认（后台服务，最常用）；ephemeral + push + 不确认（临时按顺序看一遍，即「有序消费者」）；ephemeral + pull（一次性批处理脚本）。

**durable 和 ephemeral：**

| | durable | ephemeral |
| --- | --- | --- |
| 名字 | 固定名字，例如 `billing` | 由服务端随机生成 |
| 生命周期 | 一直保存，直到显式删除（也可设置闲置多久后自动删除） | 没有客户端在读时，闲置一小段时间（默认 5 秒）自动删除 |
| 应用重启后 | 用同一个名字连上，从上次的位置接着读 | 只能新建，进度从头算 |
| 服务端节点挂了 | 状态做多副本复制，不会丢 | 无所谓 |
| 多个实例共用 | 可以，每条消息只交给其中一个 | 一般只给一个客户端用 |
| 典型用途 | 每条都必须处理的服务 | 临时查看或回放 |

**多实例共用一个 durable consumer** 是扩容的标准方式：进度只有一份，由服务端分配哪条给哪个实例；某个实例崩溃，它没确认的消息超时后交给其他实例。效果和队列组一样，多了持久化和确认。

```text
                                    ┌── 实例 1  拿到 4、7
stream ORDERS ── consumer billing ──┼── 实例 2  拿到 5、8
                                    └── 实例 3  拿到 6
```

**有序消费者**不是第三种 consumer，而是客户端库对「ephemeral + 不确认 + 按顺序读」的封装：发现漏了某条消息，就自动重建 consumer，从漏掉的位置继续。

**怎么创建和连接：**

```bash
nats consumer add ORDERS billing --filter "orders.>" --ack explicit --pull --deliver all
```

```python
# 连接已存在的 consumer；不存在就报错
sub = await js.pull_subscribe_bind("billing", stream="ORDERS")

# 这种写法会在 consumer 不存在时按默认配置自动创建
sub = await js.pull_subscribe("orders.>", durable="billing", stream="ORDERS")
```

建议：durable consumer 和 stream 一样，在部署配置里预先声明，应用只负责连接。否则新旧版本的应用可能用不同配置去创建同一个 consumer，产生冲突。

**从 NATS 拿到数据的三种方式，只有第二种需要 consumer：**

```python
# A：核心订阅。只收此刻实时发布的消息，和 stream 无关，不能回放，不用确认
await nc.subscribe("orders.>", cb=handler)

# B：通过 consumer 读 stream。有进度、能回放、要确认
sub = await js.pull_subscribe_bind("billing", stream="ORDERS")

# C：直接按序号或 subject 取一条。不经过 consumer，不记录进度
msg = await js.get_msg("ORDERS", seq=2)
last = await js.get_last_msg("ORDERS", "orders.eu.created")
```

写入不需要 consumer；持续读取 stream 一定要通过 consumer（不显式指定时，库会在背后自动建一个）。

驿站类比：durable consumer 是实名登记的长期收件人，驿站保存他的登记本，出差回来报上名字就能接着取；一家公司派 3 个人轮流来取，用同一本登记本。ephemeral consumer 是临时访客的号码牌，人走开 5 秒就作废。

### 5. pull 和 push

**pull：业务程序主动来拉。** 发一个拉取请求：「给我最多 10 条，没有的话最多等 30 秒」。有消息就立刻发，凑不够也先发已有的；暂时没有就挂着请求，等新消息或到期。协议上也是一次请求应答：

```text
→ SUB _INBOX.p1 5
→ PUB $JS.API.CONSUMER.MSG.NEXT.ORDERS.billing _INBOX.p1 36
→ {"batch":10,"expires":30000000000}                     最多 10 条，最多等 30 秒（纳秒）

← MSG orders.created 5 $JS.ACK.ORDERS.billing.1.42.17... 5
← hello
```

每条 `MSG` 都带一个 `$JS.ACK.` 开头的回复地址，里面编码了 stream、consumer、投递次数、序号等（上面做了简化）。`msg.ack()` 就是往这个地址发一条消息。

```python
sub = await js.pull_subscribe_bind("billing", stream="ORDERS")
while True:
    try:
        msgs = await sub.fetch(batch=10, timeout=30)
    except TimeoutError:
        continue                      # 30 秒内没有新消息，接着拉
    for msg in msgs:
        await handle(msg)
        await msg.ack()
```

pull 的两个好处：

- 处理能力由业务程序自己控制，处理完才拉下一批，不会被塞爆（天然反压）；
- 多实例分担自然：处理快的实例拉得多，慢的拉得少，负载自动按能力分配。

**push：服务端主动推。** 创建 consumer 时指定投递 subject，服务端主动发布到这个 subject：

```python
async def handler(msg):
    await handle(msg)
    await msg.ack()

await js.subscribe("orders.>", durable="audit-push", cb=handler, manual_ack=True)
```

服务端尽可能快地推，上限是 `max_ack_pending` 条未确认消息。问题是：推送节奏由服务端决定，业务程序慢时消息会在连接缓冲区堆积，可能被当作慢消费者断开；多实例分担要配投递组（`deliver_group`，本质是队列组），随机分配，不考虑谁快谁慢。

| | pull | push |
| --- | --- | --- |
| 谁发起 | 业务程序发拉取请求 | 服务端主动推 |
| 节奏控制 | 业务程序自己控制 | 靠 `max_ack_pending` 限制 |
| 多实例分担 | 自然，谁拉得快谁分得多 | 需要投递组，随机分配 |
| 延迟 | 稍高，通常感觉不到（拉取请求会提前挂着等） | 最低 |
| 官方建议 | 新系统默认用它 | 主要用于有序消费者等单一读者的场景 |

驿站类比：pull 是到店自提，到窗口说「给我最多 10 件」；push 是送货上门，家里已有 N 件没签收就先不送。

### 6. 从哪里开始读（deliver policy）

**deliver policy 只决定 consumer 创建时的起点。** 之后 durable consumer 靠自己记录的进度往下走，重启也不会再按 deliver policy 从头开始。起点之后的每一条新消息都会照常投递。

例子：consumer 在 10:07 创建，10:08 又到了第 6 条：

```text
序号  时间    subject
1     10:00   orders.eu.created
2     10:01   orders.us.created
3     10:02   orders.eu.paid
4     10:05   orders.eu.created
5     10:06   orders.us.paid
─────────────── 10:07 创建 consumer ───────────────
6     10:08   orders.eu.paid
```

| deliver policy | 起点 | 会收到 |
| --- | --- | --- |
| `all`（默认） | stream 里最早的一条 | 1, 2, 3, 4, 5, 6 |
| `new` | 创建之后才到达的消息 | 6 |
| `last` | 创建时 stream 里最新的那一条 | 5, 6 |
| `by_start_sequence`（`opt_start_seq = 3`） | 第 3 条 | 3, 4, 5, 6 |
| `by_start_time`（`opt_start_time = 10:04`） | 10:04 之后的第一条 | 4, 5, 6 |
| `last_per_subject` | 每个 subject 各自最新的一条，之后接着收新消息 | 2, 3, 4, 5, 6 |

同一条时间线上对比：

```text
序号:              1   2   3   4   5  │  6   7   8  ...
                                      ↑ consumer 创建的时刻

all:               ●   ●   ●   ●   ●  │  ●   ●   ●
last:                              ●  │  ●   ●   ●
new:                                  │  ●   ●   ●
last_per_subject:      ●   ●   ●   ●  │  ●   ●   ●
```

几种策略在创建时刻之后完全一样，区别只在于创建之前的消息拿多少：`all` 全部、`last` 只拿最新 1 条、`new` 1 条不拿、`last_per_subject` 每个 subject 各拿最新 1 条。stream 为空时，`last` 等于 `new`。`by_start_time` 例外，它的起点是指定的时间，和创建时刻无关。

**`last` 和 `last_per_subject` 的区别：** 「最新」是对整个 stream 算，还是对每个 subject 分别算。

| | 算法 | 例子里的结果 |
| --- | --- | --- |
| `last` | 整个 stream（或过滤后范围）里最新的 1 条 | 第 5 条 `orders.us.paid` |
| `last_per_subject` | 每个 subject 各自最新的 1 条 | 第 2、3、4、5 条（第 1 条被第 4 条覆盖） |

`last` 像「整个新闻台的最新一条新闻」，`last_per_subject` 像「每个频道各自的最新一条」。只有一个 subject 时两者相同。`last_per_subject` 适合「先拿到每个 key 的当前值，再跟踪后续变化」，KV 存储的监听就是这样实现的。

**和过滤条件一起用：** 起点只在过滤后的消息里计算。只读 `orders.eu.>` 时，`all` 收到 1、3、4、6，`last` 收到 4、6。

**配置：**

```python
from nats.js.api import AckPolicy, ConsumerConfig, DeliverPolicy

await js.add_consumer("ORDERS", ConsumerConfig(
    durable_name="replay-incident",
    deliver_policy=DeliverPolicy.BY_START_TIME,
    opt_start_time="2026-11-25T10:04:00Z",
    ack_policy=AckPolicy.EXPLICIT,
))
```

deliver policy 创建后不能修改。想换起点重读，就新建一个 consumer，读完再删掉。

| 场景 | 用哪个 |
| --- | --- |
| 新服务要处理全部已有消息 | `all` |
| 只关心从现在开始的消息 | `new` |
| 事故后重新处理某个时间点之后的消息 | `by_start_time` |
| 客户端知道上次读到第几条，要接着读 | `by_start_sequence` |
| 先拿每个 key 的当前值，再跟踪变化 | `last_per_subject` |
| 先显示最新一条，再跟踪 | `last` |

**重放速度（`replay_policy`）：** `instant`（默认）尽快发完；`original` 按消息当初到达的时间间隔发，适合用真实流量节奏做模拟测试。

驿站类比：给新收件人建档时约定从哪一件开始给他，这个约定只在建档时用一次，之后看登记本记到哪了。

### 7. ack、重新投递和流量控制

**ack 策略：**

| `ack_policy` | 含义 | 投递保证 |
| --- | --- | --- |
| `none` | 不需要确认，发出去就算完成 | 最多一次 |
| `explicit` | 每条单独确认 | 至少一次 |
| `all` | 确认第 N 条，等于把 N 及之前的全部确认 | 至少一次 |

`all` 是「批量签收」，按投递顺序算，类似 Kafka 的提交 offset。好处是少发确认；代价是不能单独标记某一条：1、2 成功、3 失败、4、5 成功时确认 5，3 也被算作已确认，等于丢了。它也不适合多实例共用：实例 A 确认 4，会把实例 B 还在处理的 3 一起确认掉，B 崩溃时 3 就丢了。所以后台服务都用 `explicit`。

**确认的四种回应：** 投递过来的消息带着 `$JS.ACK...` 回复地址，确认就是往这个地址发一条短消息：

| 方法 | 发出的内容 | 含义 |
| --- | --- | --- |
| `msg.ack()` | `+ACK` | 处理完了 |
| `msg.nak(delay=10)` | `-NAK` | 失败了，过 10 秒再投递 |
| `msg.in_progress()` | `+WPI` | 还在处理，重新开始计时 |
| `msg.term()` | `+TERM` | 这条有问题，永远不要再投递 |

```python
async def handle_one(msg):
    try:
        await process(msg.data)
    except TemporaryError:          # 例如下游暂时不可用
        await msg.nak(delay=10)
    except InvalidMessage:          # 例如格式错误，重试也没用
        await msg.term()
    else:
        await msg.ack()


async def handle_long(msg):
    for part in split_work(msg.data):
        await do(part)
        await msg.in_progress()     # 每完成一段就续期
    await msg.ack()
```

**重新投递：**

- **`ack_wait`（默认 30 秒）：** 投递时开始计时，到时间没收到确认就重新投递（pull 时交给下一个来拉的实例）。

  ```text
  12:00:00  第 42 条投递给实例 1（第 1 次）
  12:00:10  实例 1 崩溃，没有确认
  12:00:30  超时，重新投递给实例 2（第 2 次）
  12:00:50  实例 2 发送 in_progress，计时重新开始
  12:01:10  实例 2 确认，完成
  ```

- **消息元数据：** `msg.metadata.num_delivered`（第几次投递）、`sequence.stream`（stream 序号）、`num_pending`（还剩多少没投递）。
- **`max_deliver`：** 最多投递几次，默认不限。防止「毒消息」（每次处理都失败的消息）被无限重发。
- **`backoff`：** 重发间隔逐次加长，例如 `[1s, 10s, 1m, 5m]`，避免下游故障时被密集重试压垮。`max_deliver` 必须大于列表长度。
- **没有内置的死信队列。** 超过 `max_deliver` 时，服务端发布一条通知事件：

  ```text
  subject: $JS.EVENT.ADVISORY.CONSUMER.MAX_DELIVERIES.ORDERS.billing
  内容:    {"stream": "ORDERS", "consumer": "billing", "stream_seq": 42, "deliveries": 5}
  ```

  常见做法：订阅这个通知，按 `stream_seq` 直接取出原消息，存进专门的死信 stream 并告警。`term()` 也会发出类似通知。
- **重发会打乱顺序。** 严格按顺序处理要把 `max_ack_pending` 设成 1，吞吐量会明显下降。大多数场景应让业务不依赖顺序。

**流量控制：**

- **`max_ack_pending`（默认 1000）：** 这个 consumer 最多允许多少条「已投递、未确认」的消息，所有实例共享。达到上限就暂停投递。
- pull 还有针对拉取请求的限制：`max_waiting`（同时挂着的请求数）、`max_batch`、`max_expires`、`max_bytes`，一般用默认值。

**pull 模式下 `max_ack_pending` 照样起作用。** push 时它是主要的反压手段；pull 时单个实例的节奏靠 `fetch` 的条数控制，但所有实例的在途总数仍受它限制。两个常见问题：

1. **上限太小，实例空等。** 3 个实例每次各拉 500 条，上限 1000，服务端最多放出 1000 条。现象是 consumer 里积压很多，实例却很闲。经验值：`max_ack_pending` 至少等于实例数乘以每次拉取的条数。
2. **代码漏了确认，consumer 卡死。** 漏确认的消息积到上限后，服务端停止投递新消息；超时重发后又没被确认，一直卡在上限。现象是所有实例都在运行、没有报错，但不处理新消息，`nats consumer info` 显示待确认数等于上限。预防：每条退出路径都要明确回应（`ack`、`nak`、`term` 三选一），并为「待确认数接近上限」配告警。

**配置示例：**

```python
await js.add_consumer("ORDERS", ConsumerConfig(
    durable_name="billing",
    ack_policy=AckPolicy.EXPLICIT,
    ack_wait=30,
    max_deliver=5,
    backoff=[1, 10, 60, 300],
    max_ack_pending=100,
))
```

**和保留策略的关系：** `limits` 下确认只更新进度；`interest` 下所有 consumer 都确认才删；`workqueue` 下一确认就删。

驿站类比：

| JetStream | 驿站 |
| --- | --- |
| `ack` | 签字 |
| `ack_wait` | 取走 30 分钟没签字，当没取走，重新通知 |
| `in_progress` | 打电话说「还在拆，别催」 |
| `nak` | 先退回，过一会儿再送 |
| `term` | 有问题的件，不再派送 |
| `max_deliver` | 派送 5 次失败就不派了；驿站不会自动放进问题件区，要另外安排人收拾 |
| `max_ack_pending` | 同一个收件人档案最多同时有 N 件在外面没签字 |
| `ack_policy: all` | 签一张「1 到 5 号全部收到」的总签收单 |

### 8. 投递保证

一条消息要经过两段路，整体保证取决于最弱的一段：

```text
发布者 ──第一段──► stream ──第二段──► 业务程序 ──► 业务结果（例如写数据库）
```

| 段 | 做法 | 保证 |
| --- | --- | --- |
| 第一段 | 普通 `PUB` | 最多一次 |
| 第一段 | `js.publish` + 超时重发 | 至少一次 |
| 第一段 | `js.publish` + `Nats-Msg-Id` + 重发 | 去重窗口内恰好一次 |
| 第二段 | `ack_policy: none` | 最多一次 |
| 第二段 | `explicit` 确认 | 至少一次 |

**第二段的重复是怎么产生的：**

| 情况 | 过程 | 办法 |
| --- | --- | --- |
| 处理完、确认前崩溃 | 写库成功 → 崩溃 → 超时重发 → 又写一次 | NATS 无法解决，只能靠业务幂等 |
| 确认在路上丢了 | 写库成功 → `+ACK` 丢失 → 超时重发 | 用 `ack_sync()`（双重确认：等服务端回复「确认已收到」） |
| 处理超过 `ack_wait` | 实例 1 还没处理完，服务端重发给实例 2，两边同时处理 | 定期 `in_progress()` 续期，或调大 `ack_wait` |

**为什么严格的「恰好一次」做不到：** 「写数据库」和「确认消息」是两个系统里的两个动作，中间总有一个瞬间，前一个做完、后一个还没做。先写库后确认，崩溃会重复（至少一次）；先确认后写库，崩溃会丢失（最多一次）。这是分布式系统的基本限制，Kafka、RabbitMQ 也一样。

所以「恰好一次」实际是**效果上恰好一次 = 至少一次投递 + 幂等处理**。

**让处理幂等：** 最通用的做法是「已处理消息表」，和业务修改放在同一个数据库事务里：

```python
async def handle(msg):
    event = Event.model_validate_json(msg.data)
    async with db.begin() as tx:
        result = await tx.execute(
            insert(processed_events)
            .values(consumer="billing", event_id=event.id)   # (consumer, event_id) 有唯一约束
            .on_conflict_do_nothing()
        )
        if result.rowcount == 1:                  # 第一次见到这条消息
            await apply_change(tx, event)
    await msg.ack_sync()
```

- 事务提交前崩溃：去重记录和业务修改一起回滚，重发后正常处理。
- 提交后、确认前崩溃：重发后插入冲突，跳过业务修改，直接确认。
- 两个实例同时处理：唯一约束保证只有一个成功。

更轻量的做法：

- 把「增量」改成「设定」：「余额加 100」不幂等，「把订单 881 设为已付款」天然幂等。
- 带版本号的条件更新：`UPDATE ... SET ..., version = 6 WHERE id = 881 AND version = 5`。

| 想要的效果 | 发布端 | 消费端 |
| --- | --- | --- |
| 最多一次 | 普通 `PUB` | `ack_policy: none` |
| 至少一次 | `js.publish` + 重试 | `explicit` 确认 |
| 效果上恰好一次 | `js.publish` + `Nats-Msg-Id` + 重试 | `explicit` + `ack_sync` + 业务幂等 |

NATS 文档说 JetStream 支持「恰好一次」，指的是发布端去重加消费端双重确认，保证的是 NATS 和客户端之间这一段。自己的数据库写入仍要靠幂等。

驿站类比：最多一次是放门口就走；至少一次是必须签字，没签就再送，可能送两次；效果上恰好一次是收件人自己有本记录，「这个运单号收过了」，重复送来的直接签字打发走。

### 9. 驿站类比汇总

| JetStream | 驿站 |
| --- | --- |
| 核心 NATS | 快递员直接上门，没人在家就当场扔掉 |
| stream | 驿站货架，每件货只放一份 |
| `subjects` | 驿站代收的地址范围 |
| 序号 | 入库编号 |
| 保留策略、容量限制 | 存放期限和货架容量 |
| PubAck | 给寄件人的签收回执 |
| `Nats-Msg-Id` | 运单号，近期收过的不再入库 |
| consumer | 收件人档案（登记本 + 服务规则） |
| durable / ephemeral | 实名长期收件人 / 临时号码牌 |
| pull / push | 到店自提 / 送货上门 |
| deliver policy | 建档时约定从哪一件开始给 |
| ack / nak / in_progress / term | 签字 / 退回稍后再送 / 说明还在拆 / 拒收问题件 |

## 六、待学习

以下内容只做过概览，暂时跳过，用到时再细学：

- **多副本与 Raft：** 3 副本的 stream 是一个独立的 Raft 组，写入先到 leader，复制到多数副本后才回确认；leader 挂了自动选新的。还有一个管理元数据的 meta 组。
- **KV 存储：** 建在「每个 subject 只保留最近 N 条」的 stream 上，支持读写、TTL、历史版本、比较后写入、监听变化。
- **对象存储：** 把大文件切块存进 stream。
- **集群拓扑：** 集群内节点两两互联（route，端口 6222）；gateway（端口 7222）把多个集群连成超级集群；leaf node（端口 7422）接入边缘节点。
- **账户与权限：** 每个账户有独立的 subject 空间，共享需要显式导出、导入；认证支持用户名密码、token、NKey、JWT。
- **运维：** 监控端口 8222 提供 `/varz`、`/connz`、`/subsz`、`/jsz`；Telegraf 有 NATS 输入插件，也有官方 Prometheus exporter。`nats` 命令行常用命令：

  ```bash
  nats sub 'orders.>'                        # 实时查看匹配的消息
  nats pub orders.eu.created 'hello'         # 手动发一条
  nats stream ls / nats stream info ORDERS   # stream 列表和详情
  nats consumer info ORDERS billing          # consumer 进度
  nats bench test --pub 4 --sub 4            # 压测
  ```

## 七、本地实验

启动 Docker 后，开三个终端：

```bash
# 终端 1：启动服务端（加 -js 开启 JetStream）
docker run --rm -p 4222:4222 nats -js

# 终端 2：作为订阅者，手动输入协议命令
nc localhost 4222
CONNECT {"verbose":false}
SUB orders.created 1
SUB orders.created 2

# 终端 3：作为发布者
nc localhost 4222
CONNECT {"verbose":false}
PUB orders.created 5
hello
```

终端 2 会收到两条 `MSG`，分别带着 1 和 2。在终端 3 发 `PUB orders.paid 5`，终端 2 什么都收不到。

## 八、在本项目中的使用

待补充。
