# 03 Temporal

[返回目录](README.md)

> 按学习顺序记录。版本升级、失败补偿、测试、加密和 Worker 调优还没写。

## 一、Temporal 解决什么问题

Temporal 是「持久化执行」引擎，前身是 Uber 的 Cadence。它要解决的问题是：一个任务要跑很久、分很多步、中间可能崩溃，崩溃后怎么从断点继续，并且不重复已经做过的步骤。

例如处理一个订单：扣库存、扣款、等仓库确认发货（可能要等几天）、通知用户。如果在扣款之后进程崩溃：

- 不能从头再来，否则会扣两次款；
- 不能就此放弃，否则库存和钱都扣了，订单却卡住了。

自己实现的话，需要把每一步的状态写进数据库、写一个定时扫描程序找出卡住的任务、处理各种重试和超时。Temporal 把这些都做成了通用能力。这种能力叫**持久化执行（Durable Execution）**：不只是数据持久化，连「代码执行到了哪里」也持久化了，类似游戏的自动存档。

**和 Celery 这类任务队列的区别：** Celery 只管「把一个函数丢到后台执行」。多步骤之间的状态、断点续跑、等待外部事件，都要自己用数据库实现，而这恰好是最容易出错的部分。

## 二、和「类 + 文件 + 锁」自己实现的对比

两者的核心思路相同：把进度存起来，恢复时跳过已完成的步骤。区别在于存档放在哪里、跳过逻辑由谁写、出事后由谁发现和接手。

以一次运维变更为例：健康检查、执行升级、等人工确认、关闭变更单。

**自己实现：**

```python
class ChangeRunner:
    def __init__(self, change_id: str):
        self.state_file = Path(f"state/{change_id}.json")
        self.lock = FileLock(f"state/{change_id}.lock")   # 同一个变更不能同时跑两份

    def load(self) -> dict:
        return json.loads(self.state_file.read_text()) if self.state_file.exists() else {"step": 0}

    def save(self, state: dict) -> None:
        tmp = self.state_file.with_suffix(".tmp")
        tmp.write_text(json.dumps(state))
        os.replace(tmp, self.state_file)                  # 原子替换，避免写一半

    def run(self) -> None:
        with self.lock:
            state = self.load()
            if state["step"] < 1:
                health_check()
                state["step"] = 1; self.save(state)
            if state["step"] < 2:
                run_upgrade()
                state["step"] = 2; self.save(state)
            if state["step"] < 3:
                while not is_approved():
                    time.sleep(60)
                state["step"] = 3; self.save(state)
            if state["step"] < 4:
                close_ticket()
                state["step"] = 4; self.save(state)
```

**Temporal：**

```python
@workflow.defn
class ChangeWorkflow:
    def __init__(self) -> None:
        self.approved = False

    @workflow.signal
    def approve(self) -> None:
        self.approved = True

    @workflow.run
    async def run(self, change_id: str) -> None:
        await workflow.execute_activity(health_check, change_id, start_to_close_timeout=timedelta(minutes=5))
        await workflow.execute_activity(run_upgrade, change_id, start_to_close_timeout=timedelta(minutes=30))
        await workflow.wait_condition(lambda: self.approved)
        await workflow.execute_activity(close_ticket, change_id, start_to_close_timeout=timedelta(minutes=1))
```

自己实现时，每一步外面要套 `if state["step"] < N` 和 `save()`；用 Temporal 时，每一步的结果由服务端存档，SDK 恢复时自动跳过已完成的步骤。少写代码不是本质优势，真正的差别在下表：

| 方面 | 类 + 文件 + 锁 | Temporal |
| --- | --- | --- |
| 存档位置 | 本机磁盘，只有这台机器能恢复；机器挂了或 Pod 漂移，存档丢失 | 服务端数据库，Worker 无状态，任何一台都能接手 |
| 发现卡住 | 进程死了无人知道，要靠 systemd、k8s 重启加启动扫描；进程卡住不动更难发现 | 服务端按超时和心跳主动判定失败，重新派给其他 Worker |
| 防止重复执行 | 文件锁只在同一台机器有效，多副本要改用分布式锁 | Workflow ID 在整个集群唯一，同一 ID 运行中时不能再启动 |
| 长时间等待 | 进程一直挂着轮询，发版重启会打断；或者拆成回调，流程被拆散 | 等待持久化，不占进程和线程；外部发来 Signal 后从 `await` 处继续 |
| 重试和超时 | 自己写 | 每一步声明重试策略和超时 |
| 并发和扩容 | 自己开线程或写分发机制 | 任务进入任务队列，加 Worker 副本即可 |
| 可见性 | 自己写脚本扫状态文件，通常只有步骤号 | Web UI 查询所有流程，每一步的输入输出、耗时、失败原因、重试次数 |

**两者都存在的风险窗口：某一步已经做完，但在保存进度之前崩溃了。**

- 自己实现：`run_upgrade()` 完成后、`save()` 之前进程挂了，恢复后会再升级一次。
- Temporal：Activity 执行完，Worker 在回报结果之前挂了，服务端会重新派这一步。

所以有副作用的步骤，在两种方案里都要自己保证可以重复执行，例如执行前先检查是否已经升级过。

**Temporal 的代价：**

| 方面 | 类 + 文件 + 锁 | Temporal |
| --- | --- | --- |
| 部署 | 一个脚本 | 多运维一个服务端和一个数据库 |
| 学习成本 | 普通 Python | Workflow 代码有确定性约束 |
| 修改流程 | 改步骤编号要兼容旧状态文件 | 改 Workflow 代码要保证正在运行的旧流程能正确重放 |

单机运行、任务不多、出问题人工处理就行的工具，自己实现完全够用，而且更简单。多副本部署、并发任务多、有长时间等待、需要统一查看状态、有多种流程要共用一套机制，这些情况满足得越多，Temporal 越划算。

## 三、核心概念

| 概念 | 含义 |
| --- | --- |
| Workflow | 编排逻辑，用普通 Python 写，决定「下一步做什么」。必须是确定性的：不能直接读时间、生成随机数或发网络请求 |
| Activity | 有副作用的一步，比如调接口、写数据库。每一步都可以单独配置超时和重试 |
| Worker | 我们自己的进程，从 task queue 领任务来执行。Workflow 代码和 Activity 代码都运行在 Worker 里 |
| Task Queue | 任务队列。Worker 监听某个队列，Temporal 把任务放进队列等 Worker 来领 |
| 事件历史（Event History） | Temporal 服务端为每个 Workflow 保存的一串事件：启动、每个 Activity 的结果、定时器、外部信号…… |
| 重放（Replay） | Worker 换了（崩溃、扩缩容）之后，新 Worker 从头执行 Workflow 代码，遇到历史里已有结果的步骤直接返回结果，从而恢复到崩溃前的状态 |
| Namespace | 隔离单位，可以按环境或团队划分，各自设置历史保留期 |

```python
@workflow.defn
class OrderWorkflow:
    def __init__(self) -> None:
        self.shipped = False

    @workflow.signal
    def confirm_shipped(self) -> None:          # 外部（仓库系统）发来的信号
        self.shipped = True

    @workflow.run
    async def run(self, order: Order) -> str:
        await workflow.execute_activity(
            reserve_inventory, order, start_to_close_timeout=timedelta(seconds=30))
        await workflow.execute_activity(
            charge_payment, order, start_to_close_timeout=timedelta(minutes=1),
            retry_policy=RetryPolicy(maximum_attempts=3))
        await workflow.wait_condition(lambda: self.shipped)   # 等仓库确认，等三天也行
        await workflow.execute_activity(
            notify_user, order, start_to_close_timeout=timedelta(seconds=30))
        return "done"
```

假设 `charge_payment` 完成后机器重启：恢复后不会再扣一次款，也不会再扣一次库存，而是接着等仓库确认。

### 崩溃恢复的过程

崩溃时，Temporal 里这个 Workflow 的历史大致是：

```text
1  Workflow 启动          输入 {order_id: 881}
2  Activity 完成          reserve_inventory → ok
3  Activity 完成          charge_payment    → {payment_id: p-77}
4  Activity 已调度        notify_user       ← 正在执行时崩溃
```

1. Temporal 发现第 4 步超时（例如心跳停止），把它重新放回 task queue。
2. 另一个 Worker 领到任务，从 `run()` 第一行开始重放：
   - 执行到 `reserve_inventory` 时，SDK 发现历史第 2 条已有结果，直接返回，不会真的再执行；
   - `charge_payment` 同理，直接返回历史第 3 条的结果，不会再扣款；
   - 执行到 `notify_user` 时历史里没有结果，这才真正执行。

这就是 Workflow 代码必须确定性的原因：重放时要走完全相同的路径，才能和历史一一对上。

## 四、Workflow 和 Activity 的划分

### 1. 基本规则

- **Workflow**：流程本身。决定先做什么、后做什么、走哪个分支、要不要等待。只做决定，不接触外部世界。
- **Activity**：每一个真正干活的动作：SSH 执行命令、调接口、读写数据库、读写文件。

类比游戏存档：Activity 是「一关」，Workflow 是「关卡路线」，存档点就在每个 Activity 完成的地方。

```python
@activity.defn
async def health_check(change_id: str) -> HealthReport:
    ...   # 可以随便做 I/O


@workflow.defn
class ChangeWorkflow:
    @workflow.run
    async def run(self, change_id: str) -> str:
        report = await workflow.execute_activity(
            health_check, change_id, start_to_close_timeout=timedelta(minutes=5))
        if not report.healthy:                      # 根据结果做决定，这是 Workflow 的活
            await workflow.execute_activity(
                close_ticket, args=[change_id, "aborted"], start_to_close_timeout=timedelta(minutes=1))
            return "aborted"
        await workflow.execute_activity(
            run_upgrade, change_id, start_to_close_timeout=timedelta(minutes=30))
        await workflow.execute_activity(
            close_ticket, args=[change_id, "done"], start_to_close_timeout=timedelta(minutes=1))
        return "done"
```

Workflow 里从不直接调用 `health_check(...)`，而是通过 `workflow.execute_activity` 交给 Temporal 执行，Temporal 才知道「这是一关」，才会在完成后记下结果。

**为什么升级必须做成 Activity：** 恢复时，Temporal 会把 Workflow 代码**从第一行重新执行一遍**。遇到 `execute_activity` 时，存档里有结果就直接返回，不再执行；但如果在 Workflow 里直接写 `subprocess.run(["./upgrade.sh"])`，这只是一行普通代码，没有存档，恢复时升级会再跑一遍。

由此得到 Workflow 代码的两条规则：

1. 随时可能被从头重新执行，所以这一遍必须没有副作用；
2. 重新执行时必须走完全相同的路径，这叫「确定性」。

| 问自己 | 是 → 放 Activity | 否 → 可以放 Workflow |
| --- | --- | --- |
| 会接触外部世界吗？（网络、文件、数据库、子进程） | ✓ | |
| 每次执行结果可能不同吗？（当前时间、随机数、读取外部状态） | ✓ | |
| 可能失败、需要重试吗？ | ✓ | |
| 只是根据已有数据做判断、循环、拼参数？ | | ✓ |

### 2. Workflow 里为什么不能做 I/O，即使 I/O 是幂等的

| 原因 | 说明 |
| --- | --- |
| 执行次数不可控 | Worker 重启、缓存淘汰、对不在缓存里的 Workflow 发起查询、跑重放测试，都会把 Workflow 代码重新执行一遍，I/O 也跟着执行。幂等只保证状态不乱，不保证没有代价 |
| 结果参与判断就会出错 | 重放时重新读到了不同的值，走了另一个分支，和存档对不上，SDK 报非确定性错误，Workflow 卡住 |
| 没有超时、重试和记录 | Workflow Task 默认 10 秒超时；Python SDK 发现 Workflow 代码 2 秒不交出控制权，报 `Potential deadlock detected`；这次 I/O 也不会出现在历史里 |
| Python SDK 会拦截一部分 | Workflow 代码默认运行在沙箱里，很多已知的非确定性调用会抛出 `RestrictedWorkflowAccessError`；Workflow 的事件循环也不支持真正的网络 I/O |

正确的做法：

| 想做的事 | 用什么 |
| --- | --- |
| 当前时间、随机数、UUID | `workflow.now()`、`workflow.random()`、`workflow.uuid4()`，值记进存档，重放时相同 |
| 打日志 | `workflow.logger`，重放期间自动不输出 |
| 很短的 I/O，不想走完整的任务派发 | 本地 Activity：`workflow.execute_local_activity`，在同一个 Worker 里直接执行，结果照样存档 |
| 其他所有 I/O | 普通 Activity |

### 3. 重放一致性和业务一致性

**重放时，Workflow 用到的所有外部信息都必须来自存档，而不是重新去取。** Activity 的结果、Signal、`workflow.now()` 来自存档；直接读的文件、系统时间、接口返回值不是。

以读配置为例：

```python
# 错误：直接在 Workflow 里读文件
mode = json.load(open("change.json"))["mode"]

# 正确：通过 Activity 读
cfg = await workflow.execute_activity(load_config, change_id, ...)
```

| 时间 | 直接读文件 | 通过 Activity 读 |
| --- | --- | --- |
| 10:00 | 读到 `canary`，调度 `upgrade_one_host`。读文件这件事没有存档 | `load_config` 返回 `canary`，结果存档；调度 `upgrade_one_host` |
| 10:05 | 配置被改成 `full` | 配置被改成 `full` |
| 10:10 Worker 重启，重放 | 重新读到 `full`，代码要调度 `upgrade_all_hosts`，和存档不符，报非确定性错误 | `load_config` 不真正执行，直接返回存档里的 `canary`，路径一致，继续执行 |

**Activity 失败重试期间配置被改了：** 只有成功那一次的结果会存档。第 1 次失败（或者读到了但回报前崩溃）的值，Workflow 从来没见过，所以对 Temporal 来说没有不一致。

但业务上可能出问题：审批时看到的是 v1，执行时读到的是 v2。这是业务一致性，要自己设计：

| 做法 | 怎么做 |
| --- | --- |
| 启动时传入快照 | 把配置内容直接作为 Workflow 的输入，输入记在存档第一条 |
| 读取时指定版本 | `load_config(change_id, revision="abc123")`，从 Git 读取指定提交，重试多少次都一样 |
| 读取后校验 | 返回内容和版本号，Workflow 对比审批时记录的版本号，不一致就中止 |

**配置写死在 Workflow 代码里时：** 改配置就是改代码。旧流程被新代码重放时同样会走到另一个分支，这是版本升级要解决的问题。

### 4. Activity 的输入输出

- **能序列化**：基本类型、`dataclass`、Pydantic 模型，不能传数据库连接、文件句柄。
- **不能太大**：单个值默认上限约 2MB。大日志之类在 Activity 里上传到对象存储，只返回地址。

### 5. 一个 Activity 该多大

**判断标准：这一步失败后，能不能整体重做。** 以在 10 台主机上升级为例：

| 划分方式 | 结果 |
| --- | --- |
| 整个升级是一个 Activity | 第 7 台失败时，1 到 6 台也要重新升级 |
| 每台主机一个 Activity（推荐） | 只重试第 7 台；Web UI 上能看到每台的进度 |
| 每条命令一个 Activity | 历史条目暴涨，调度开销大 |

耗时很长的 Activity 可以把进度写进心跳（heartbeat details），重试时从上次记录的位置接着做，相当于在 Activity 内部再存检查点。

### 6. 至少执行一次、幂等和声明式

**Activity 是「至少执行一次」，不是「恰好执行一次」。** Activity 可能已经把事做完了，但 Worker 在回报结果之前崩溃，Temporal 会再执行一次。所以有副作用的 Activity 必须幂等。

**幂等**：同一个操作，用同样的输入执行多次，系统最终状态和执行一次相同。例如 Ansible 渲染模板，参数不变时第二次执行报告 `ok` 而不是 `changed`。

幂等有一个前提：**输入相同**。周一和周五各跑一次 playbook，中间有人改了 `group_vars`，两次渲染结果不同，但两次都是幂等的。Temporal 重放的要求更严格：周五重放周一的流程，必须做出和周一完全相同的决定，这要靠存档。

| 要求 | 含义 | 作用在哪里 | 谁来保证 |
| --- | --- | --- | --- |
| 幂等 | 重复执行不会把系统状态弄乱 | Activity | 写 Activity 的人 |
| 确定性 | 重放时得到相同的值、走相同的路径 | Workflow 代码 | 存档，加上「不在 Workflow 里做 I/O」 |

**幂等和声明式：** 声明式描述「最终应该是什么样」，由工具先观察现状，有差异才修改。声明式的操作天然幂等；幂等的操作不一定是声明式的。

| 操作 | 写法 | 是否幂等 |
| --- | --- | --- |
| Ansible `template`、`lineinfile` | 声明式 | 是 |
| Ansible `shell: echo "x" >> file` | 命令式 | 否 |
| Ansible `shell` 加 `creates: /path` | 命令式，带「做过就跳过」的检查 | 是 |
| `mkdir -p`、`rm -f`、`UPDATE ... SET status = 'done'` | 命令式 | 是 |
| `UPDATE quota SET remaining = remaining - 30` | 命令式 | 否 |

声明式不是没有过程，而是过程由工具作者写好了：一段通用的「先观察现状、再走到终态」的逻辑，例如 Ansible 模块、k8s 控制器的调和循环。区别在于：

| | 命令式 | 声明式 |
| --- | --- | --- |
| 类比 | 「按这 10 步操作」的 SOP | 「调成和标准配置一致」，由会做这件事的人执行 |
| 前提 | 起点得是预想的样子 | 工具必须支持这个终态 |
| 优点 | 每一步看得见，可以任意编排 | 起点不同也能做对，可以反复执行 |
| 缺点 | 起点不同可能出错，重复执行可能出事 | 过程封装在工具里，不支持的做不了。大多数工具能预览：`--check --diff`、`terraform plan`、`kubectl diff` |

声明式擅长「保持某个状态」，Temporal 擅长「走完一段有顺序、可能不可逆的过程」。实际中常常组合：外层 Workflow 编排顺序，每个 Activity 写成声明式，比如「确保这台主机的版本是 X」：先检查，已经是 X 就直接返回。这样 Activity 天然幂等。

### 7. 心跳

Activity 执行期间定期调用 `activity.heartbeat()`。配置了 `heartbeat_timeout`（例如 30 秒）后，超时没收到心跳，Temporal 就判定 Worker 挂了，安排重试，不用等到整个 Activity 的超时时间。

### 8. 同步和异步的 Activity

Python SDK 里，`async def` 的 Activity 运行在 Worker 的事件循环上。在里面调用 `subprocess.run`、`requests`、paramiko 这类阻塞库，会卡住整个 Worker 的其他 Activity。调用阻塞库的 Activity 应该写成普通的 `def`，并在启动 Worker 时传入 `activity_executor=ThreadPoolExecutor(...)`，让它们在线程池里执行。原理见 [08 Python 并发](08-python-concurrency.md)。

## 五、Server、Worker 和 Client

### 1. 三个角色

| 角色 | 是什么 | 做什么 |
| --- | --- | --- |
| Client | 任何调用 Temporal API 的程序，比如运维平台的后端接口 | 启动 Workflow、发 Signal、查询状态、取消 |
| Temporal Server | 独立部署的服务，背后有一个数据库 | 保存存档，维护任务队列，计时，判断超时。**不运行任何业务代码** |
| Worker | 自己写、自己部署的进程 | 注册 Workflow 和 Activity 代码，从任务队列领任务，执行完回报结果 |

类比外卖平台：Client 是下单的顾客，下了单就可以走；Server 是平台，记录订单状态、维护待接单列表、超时重新派单，但自己不做饭也不送餐；Worker 是骑手，主动打开 App 抢单。

另一套类比用来记「方案在谁手里」。Client 是甲方，Server 是项目办公室，Worker 是外包公司。

| Temporal | 在这套类比里 |
| --- | --- |
| Client | 甲方：立项、问进度（Query）、签字（Signal、Update）、叫停（取消） |
| Server | 项目办公室：施工日志、派单、闹钟。不看方案，不干活，也不判断业务对错 |
| Task Queue | 按资质划分的公告栏 |
| Worker 进程 | 外包公司。一个进程里通常既注册了 Workflow，也注册了 Activity |
| Workflow 代码 | 施工方案。每个 Worker 手里一份，Server 上没有 |
| Workflow Task | 「日志有更新，请决定下一步」 |
| Activity Task | 一张具体的工单 |
| sticky 缓存 | 包工头脑子里记着的进度 |
| 重放 | 新 Worker 拿着同一份方案，逐条核对施工日志 |

三件事和字面意思不一样：

- Server 保存的是事件历史和当前状态，不是 Workflow 代码。下一步做什么，要由 Worker 执行代码才知道。
- Worker 交回的是「请安排这一步」，Server 负责记下并派发，不审核这一步做得对不对。
- 等人工确认用的是 `wait_condition` 加上 Signal 或 Update。`await` 除了等 Activity，还可以等条件、等时间、等子 Workflow。

**Worker：**

```python
async def main() -> None:
    client = await Client.connect("localhost:7233")
    worker = Worker(
        client,
        task_queue="changes",                                   # 从哪个队列领任务
        workflows=[ChangeWorkflow],                             # 会执行哪些 Workflow
        activities=[health_check, run_upgrade, close_ticket],   # 会执行哪些 Activity
        activity_executor=ThreadPoolExecutor(max_workers=10),   # 同步 def 的 Activity 在线程池里跑
    )
    await worker.run()


asyncio.run(main())
```

**Client：**

```python
client = await Client.connect("localhost:7233")
handle = await client.start_workflow(
    ChangeWorkflow.run, "12345",
    id="change-12345",                 # 同一个 ID 同时只能有一个在运行
    task_queue="changes",              # 必须和 Worker 监听的一致
)
# 一返回就表示 Server 已经记下了，不用等流程跑完

await handle.signal(ChangeWorkflow.approve)
result = await handle.result()
```

**Server：** 本地开发用 `temporal server start-dev`，gRPC 在 `localhost:7233`，Web UI 在 `http://localhost:8233`。

### 2. 一次变更中三个角色各做什么

| 步骤 | Client | Server | Worker |
| --- | --- | --- | --- |
| 1 | `start_workflow` | 记下启动和输入，在 `changes` 队列里放一个「执行这个 Workflow」的任务 | |
| 2 | | | 领到任务，执行到 `execute_activity(health_check)` 停下，回报「请安排 health_check」 |
| 3 | | 记下，放一个 Activity 任务 | |
| 4 | | | 领到任务，执行 `health_check`，回报结果 |
| 5 | | 记下结果，放一个「有结果了，下一步做什么」的任务 | |
| 6 | | | Workflow 从 `await` 处继续，以此类推 |
| 7 | | 执行到 `wait_condition` 时记下「在等审批」，期间不占用任何 Worker | |
| 8 | `signal(approve)` | 记下 Signal，放一个「有新消息」的任务 | |
| 9 | | | Workflow 继续执行升级、关闭变更单 |

同一个 Execution 的 Workflow 任务，同一时刻只有一个在执行，并且优先回到上次处理它的 Worker。Activity 任务没有这个限制，谁先领走谁执行。见本节第 6 小节。

### 3. 为什么是 Worker 主动来领

Worker 用**长轮询**领任务：问 Server「有没有我的任务」，没有时 Server 把请求挂住最长约 1 分钟，有任务立刻返回，超时 Worker 再问一次。

| 好处 | 说明 |
| --- | --- |
| 网络上只需要单向连通 | Worker 能访问 Server 的 7233 端口就行，不用开放任何端口，可以部署在只出不进的内网区域 |
| 扩容不用配置 | 多启动几个 Worker，自然一起领任务，Server 不需要知道有多少个 |
| 天然的负载控制 | Worker 忙不过来就不领新任务，任务在队列里排队 |

### 4. 某一方挂了会怎样

| 情况 | 结果 |
| --- | --- |
| 某个 Worker 挂了 | 它手上的 Activity 超时或心跳超时后被重新派给其他 Worker，存档不丢 |
| 所有 Worker 都挂了 | 任务在队列里积压，不丢失，Worker 恢复后从断点继续 |
| Server 挂了 | 所有流程暂停推进，状态在数据库里，Server 恢复后继续。生产环境部署多副本 |
| Client 挂了 | 没有影响，`start_workflow` 返回后流程就和 Client 无关了 |

**状态在 Server，执行在 Worker，两者分开。** 执行的进程可以随时死掉、随时替换，状态不受影响。

### 5. Server 内部组件

```mermaid
flowchart TB
    subgraph clients["Temporal 客户端（业务服务）"]
        STARTER["订单 API<br/>StartWorkflow<br/>Signal、Query、Update、Cancel"]
    end
    subgraph server["Temporal Server（不运行任何业务代码）"]
        FE["Frontend<br/>gRPC 入口、认证、限流"]
        HIS["History<br/>每个 Workflow 的状态和事件历史<br/>定时器、超时检测<br/>按分片划分"]
        MAT["Matching<br/>管理 task queue<br/>把任务交给来拉取的 Worker"]
        IW["Internal Worker<br/>系统任务：归档、批量操作、定时调度"]
    end
    subgraph store["Temporal 的持久化"]
        DB[("主库<br/>事件历史、运行状态、待办任务")]
        VIS[("visibility 库<br/>按状态、类型、自定义属性检索")]
    end
    subgraph workers["Worker（业务进程，每个版本一组）"]
        W1["order-worker v2<br/>task queue: orders-v2<br/>Workflow 代码 + Activity 代码"]
        W2["order-worker v1<br/>旧版本，跑完存量任务后下线"]
    end
    UI["Temporal Web UI"]
    CODEC["Codec Server<br/>为 UI 解密历史数据"]
    STARTER --> FE
    UI --> FE
    UI -.-> CODEC
    FE --> HIS
    FE --> MAT
    HIS <--> MAT
    IW --> FE
    HIS --> DB
    HIS --> VIS
    MAT --> DB
    W1 -->|"长轮询拉取任务<br/>回报结果"| FE
    W2 --> FE
    W1 --> EXT["支付、库存等外部系统"]
```

| 组件 | 作用 |
| --- | --- |
| Frontend | 所有请求的入口：客户端启动和查询 Workflow、Worker 拉取任务，都经过它 |
| History | 核心组件。保存每个 Workflow 的事件历史和当前状态，负责定时器和超时检测。按分片划分，每个 Workflow 固定落在一个分片上。**分片数在集群创建时确定，之后不能修改**，需要提前规划 |
| Matching | 管理 task queue，把任务交给正在长轮询这个队列的 Worker |
| Internal Worker | Temporal 自己的系统任务，和业务 Worker 无关 |
| 主库、visibility 库 | 支持 PostgreSQL、MySQL、Cassandra。visibility 也可以用 Elasticsearch |
| Web UI + Codec Server | 查看每个 Workflow 的历史。历史数据可以加密，UI 通过 Codec Server 解密 |
| Worker | 业务进程，运行 Workflow 代码和 Activity 代码 |

部署方式：

- **本地：** `temporal server start-dev` 一条命令，所有服务端组件在一个进程里，内置 SQLite，UI 在 `localhost:8233`。
- **生产：** Helm 部署，各组件分开扩容；或使用托管的 Temporal Cloud。

### 6. 业务侧全图

上一小节是 Server 内部。把业务服务放进来之后，要分开两个数据库，也要分清谁才是 Client。

谁调用 Temporal 的 API，谁就是 Client。前面的告警例子里，API 直接发 Signal，所以 API 是 Client。本项目里 Run API 只把受理记录和 outbox 写进业务库，由派发器去启动 Workflow，派发器才是 Client。

```mermaid
flowchart TB
    U["调用方"]
    subgraph biz["业务服务"]
        API["Run API"]
        D["派发器<br/>本项目里的 Temporal Client"]
    end
    BPG[("业务 PostgreSQL<br/>受理记录、outbox、状态、报告")]
    subgraph ts["Temporal Server<br/>不运行业务代码"]
        FE["Frontend"]
        HIS["History"]
        MAT["Matching"]
    end
    TDB[("Temporal 数据库<br/>事件历史、待办任务<br/>只有 Server 读写")]
    subgraph wk["Agent Worker"]
        WF["Workflow 代码<br/>决定下一步"]
        ACT["Activity 代码<br/>真正干活"]
    end
    EXT["模型网关、工具网关、NATS"]
    UI["Temporal Web UI"]

    U --> API
    API --> BPG
    D --> BPG
    D --> FE
    FE --> HIS
    FE --> MAT
    HIS <--> MAT
    HIS --> TDB
    MAT --> TDB
    WF <-->|"领 Workflow 任务<br/>回报命令"| FE
    ACT <-->|"领 Activity 任务<br/>回报结果"| FE
    ACT --> BPG
    ACT --> EXT
    UI --> FE
```

| 数据 | 存在哪里 | 谁能读写 |
| --- | --- | --- |
| 事件历史、Workflow 输入输出、Activity 参数和结果、Signal、定时器、待办任务 | Temporal 自己的数据库 | 只有 Temporal Server。Worker 和业务服务都不直连 |
| 受理记录、outbox、状态、报告、配额 | 业务 PostgreSQL | Run API、派发器，以及 Worker 里的 Activity |
| 执行到一半时的 Workflow 变量 | Worker 内存里的缓存 | 丢了可以按历史重建 |

两个库可以放在同一个 PostgreSQL 集群里，但是两个独立的 database。和业务库交互的是 Activity。Workflow 代码只通过 `await` 把命令交给 Server。

一次执行在两边之间的往返：

```mermaid
sequenceDiagram
    autonumber
    participant D as 派发器
    participant S as Temporal Server
    participant WA as Worker A
    participant WB as Worker B
    participant BPG as 业务 PostgreSQL

    D->>S: 启动 Workflow，ID 为 run_123
    S-->>D: 已记下。Client 到此结束
    WA->>S: 领到 Workflow 任务
    WA->>WA: 执行到 await execute_activity
    WA->>S: 回报命令：请安排这个 Activity
    WB->>S: 领到 Activity 任务
    WB->>BPG: 写入业务状态
    WB->>S: 回报结果
    WA->>S: 再来领。这个任务优先回到 A
    WA->>WA: 从 await 的下一行继续
```

和「一条消息领走后自己跑完全程」的队列不同：这里每跨过一个 `await`，Worker 都把这一步交回 Server，Server 记下之后再放出下一个任务。

**同一个 Execution 为什么同时只有一个 Workflow 任务。** 两个 Worker 拿着同一份历史同时往下执行，会把同一步安排两次。Server 对每个 Execution 采用单一写入者：同一个 Workflow ID 的请求落到同一个 History 分片，同一时刻最多放出一个 Workflow Task。`asyncio.gather` 同时安排的多个 Activity 可以并行，那部分写业务库的竞态要自己处理，例如状态序号、条件更新。

优先回到原来的 Worker，靠的是 sticky，不是分片：

| | History 分片 | sticky |
| --- | --- | --- |
| 决定什么 | 这份历史归 Server 里的哪个节点 | 下一个 Workflow 任务优先派给哪个 Worker |
| 依据 | `hash(Workflow ID)`，固定不变 | 上一次是谁处理的 |
| Worker 挂了 | 记录一直在 Server 上，不在 Worker 上 | 大约 10 秒内没人来领，任务回到普通队列，别的 Worker 重放后接手 |

Activity 任务没有 sticky，谁先来谁领。

### 7. 实例是 Workflow Execution

「实例」指的是 Server 上的一次 Workflow Execution，不是 Python 里 `HostPatrolWorkflow()` 这个对象。代码里不用把 Execution 传来传去，用 Workflow ID 向 Server 要句柄即可：`client.get_workflow_handle("run_123")`。

| | Workflow Execution | Worker 内存里的对象 |
| --- | --- | --- |
| 在哪里 | Server：事件历史，加上当前状态 | Worker 进程 |
| 丢了会怎样 | 这是正本 | 按历史重放就能重建 |

```text
Namespace
└── Workflow ID：业务键，例如 run_123
    └── Run ID：每一次执行一个。这才是 Workflow Execution
        ├── 事件历史
        ├── Activity Execution：工单号是 Activity ID，重试只把尝试次数加一
        ├── Timer、Signal、Update：记在这份历史上
        └── 子 Workflow：另一个独立的 Workflow Execution
```

| 名称 | 是不是一份独立档案 | 说明 |
| --- | --- | --- |
| Workflow Execution | 是 | 有 Workflow ID 和 Run ID，可以单独查询、取消、终止。重新启动、continue-as-new、reset 都会在同一个 Workflow ID 下生成新的 Run |
| Activity Execution | 挂在所属的 Workflow Execution 上 | 每次 `execute_activity` 一个。默认按安排顺序编号。Web UI 里从所属 Workflow 的 Pending Activities 查看 |
| 子 Workflow | 是 | 有自己的 ID 和历史，并记着父 Execution 是谁 |
| Timer、Signal、Update | 挂在所属的 Workflow Execution 上 | Update 有 Update ID，用于去重 |
| Workflow Task、Activity Task | 不是档案 | 队列里的派工通知。领走即结束，丢了 Server 会按当前状态再放一张 |
| Schedule | 是，独立对象 | 有 Schedule ID。到点启动新的 Workflow Execution |

## 六、Task Queue

Task Queue 是 Server 上一个**有名字的任务队列**，是任务和 Worker 之间唯一的连接。类比外卖平台按区域分单：东区的订单只派给在东区接单的骑手。

### 1. 名词对齐

| 名词 | 是什么 | 类比 |
| --- | --- | --- |
| Workflow 定义 | 写好的 `ChangeWorkflow` 类 | 菜单上的一道菜 |
| Workflow 执行 | 一次具体运行，比如 `change-12345` | 一张具体的订单 |
| Activity 定义 | 写好的 `health_check` 函数 | 一道工序的做法 |
| Worker | 一个进程，注册了一些 Workflow 和 Activity，监听一个队列 | 一个厨房，挂着它会做的菜谱 |
| Task Queue | Server 上的队列名 | 一个出单口 |

监听队列的永远是 Worker，不是 Workflow。

### 2. 谁决定任务进哪个队列

| 任务 | 进哪个队列 | 谁决定 |
| --- | --- | --- |
| Workflow 任务（首次，以及之后每次「下一步做什么」） | `start_workflow` 时指定的队列，整个执行期间不变 | Client |
| Activity 任务 | 默认是 Workflow 的队列，可以用 `task_queue` 指定 | Workflow 代码 |
| 子 Workflow | 默认是父 Workflow 的队列，可以指定 | Workflow 代码 |

- Client 只能启动 Workflow，或对运行中的 Workflow 发 Signal、查询、取消；Activity 只能由 Workflow 安排。
- 多个 Workflow 执行、多种 Workflow 都可以进同一个队列，前提是这个队列上的 Worker 都注册了。
- 一次执行只属于一个队列，但可以把 Activity、子 Workflow 放到别的队列，或者为每个队列启动一个独立的执行。
- Worker 不直接往队列里放任务：Workflow 代码回报命令，由 Server 把任务放进队列。
- 同一个队列名下，Workflow 任务和 Activity 任务分开排队，只注册了 Activity 的 Worker 只领 Activity 任务。

### 3. 为什么 Worker 要注册 Activity

Workflow **只引用 Activity 的名字**。执行到 `execute_activity(health_check, ...)` 时，Worker 回报的命令只包含名字 `"health_check"`、序列化后的参数、队列和超时。领到这个任务的 Worker 拿名字在自己的注册表里查出函数来执行，`activities=[...]` 就是在建这张「名字 → 函数」的表。

所以 Activity 可以由另一台机器上的 Worker 执行，甚至用另一种语言实现；Workflow 也可以直接用字符串调用：`workflow.execute_activity("health_check", ...)`。

**Worker 没注册某个 Activity 时：** 领到任务后报 `Activity function close_ticket is not registered on this worker`，算一次 Activity 失败。默认重试策略无限重试，Workflow 卡在这一步，UI 上重试次数一直涨。部署注册了它的 Worker 后，下一次重试成功。Workflow 定义没注册时类似，Workflow 任务被反复重派。

### 4. 按机房路由 Activity

```python
@workflow.run
async def run(self, req: ChangeRequest) -> str:
    dc_queue = queues.ops_dc(req.dc)            # 由输入决定，满足确定性
    await workflow.execute_activity(
        health_check, req.change_id, task_queue=dc_queue,
        start_to_close_timeout=timedelta(minutes=5))
    await workflow.execute_activity(
        run_upgrade, req.change_id, task_queue=dc_queue,
        start_to_close_timeout=timedelta(minutes=30))
    await workflow.execute_activity(
        close_ticket, args=[req.change_id, "done"],   # 不指定，用 Workflow 自己的队列
        start_to_close_timeout=timedelta(minutes=1))
    return "done"
```

```python
# 中心 Worker 程序：负责 changes 队列
Worker(client, task_queue=queues.CHANGES,
       workflows=[ChangeWorkflow, RollbackWorkflow], activities=[close_ticket])

# 机房 Worker 程序：同一个镜像部署到各个机房，不注册任何 Workflow
Worker(client, task_queue=queues.ops_dc(os.environ["DC"]),
       activities=[health_check, run_upgrade],
       activity_executor=ThreadPoolExecutor(max_workers=10))
```

```text
Client ── start_workflow(task_queue="changes") ──▶ Server
                                                    │ Workflow 任务 → changes
中心 Worker ◀── 领到 Workflow 任务 ──────────────────┘
   回报命令：「安排 health_check，放进 ops-dc-east」
                                                    ▼
                                                  Server
                                                    │ Activity 任务 → ops-dc-east
机房 Worker ◀── 领到 Activity 任务 ──────────────────┘
   执行 health_check，回报结果 → Server → Workflow 任务 → changes → 中心 Worker 继续
```

两个 Worker 之间从不直接通信，都只和 Server 打交道。机房只需要能主动连到 Server，不用开放端口。同样的思路适用于：只有部分机器装了某个工具、有某种权限或凭证、有 GPU。

机房 Worker 全部下线时，任务会一直在队列里等，默认没有时限。要及时发现，需要给 Activity 设置「从安排到开始执行最多等多久」的超时。

### 5. 维护队列约定

Worker 运行时并不知道队列里会来什么任务，Server 也不检查。队列名是发送方和接收方之间的约定，和 NATS subject 一样。两条实践：

- **队列名定义成常量**，放在共享模块里，Client、Workflow、Worker 都引用它，不手写字符串；
- **一个队列只对应一个 Worker 程序**（同一个镜像），这样「这个队列会收到什么」就等于「这个程序注册了什么」。

Worker 注册的内容，要和「它监听的队列会收到哪些任务」一致，而不是和「Workflow 用到了哪些 Activity」一致。

### 6. 常见的坑

| 坑 | 现象 | 排查或解决 |
| --- | --- | --- |
| 队列名写错 | 启动不报错，Workflow 显示运行中但永远没有进展 | `temporal task-queue describe --task-queue <名字>`，Pollers 为空说明没人监听 |
| 同一个队列上的 Worker 注册内容不同 | 偶发「没有注册」的失败和重试。滚动发布时新旧版本同时在线最常见；也可能是不相干的服务用了 `default` 这类通用队列名 | 队列名起得具体；版本升级的办法见后文 |
| 依赖队列顺序 | 队列默认分成几个分区，不保证严格先进先出 | 需要顺序时在 Workflow 里用 `await` 表达 |

### 7. 并发和限速

| 配置 | 作用范围 | 用途 |
| --- | --- | --- |
| `max_concurrent_activities` | 单个 Worker | 同时最多执行多少个 Activity，满了不再领新任务 |
| `max_concurrent_workflow_tasks` | 单个 Worker | 同时最多处理多少个 Workflow 任务 |
| `max_activities_per_second` | 单个 Worker | 每秒最多开始多少个 Activity |
| `max_task_queue_activities_per_second` | 整个队列，由 Server 控制 | 不管多少个 Worker，每秒最多派出多少个 Activity。适合保护有调用频率限制的外部接口 |

每个 Worker 还会自动创建一个私有队列，Server 把它缓存着的 Workflow 的后续任务优先派过去，这就是 sticky 缓存，不需要管理。

### 8. 和 NATS 队列组的区别

| | NATS 队列组 | Temporal Task Queue |
| --- | --- | --- |
| 持久化 | 核心 NATS 不持久化；JetStream 持久化 | 持久化 |
| 执行结果 | NATS 不关心 | Worker 必须回报，Server 记进存档 |
| 超时和重试 | JetStream 有 `ack_wait` 和重投 | 每个 Activity 有自己的超时和重试策略 |
| 流程状态 | 不管 | 队列只派活，状态在存档里 |

## 七、事件历史

Server 为每个 Workflow 执行保存一串事件，编号从 1 开始递增，**只追加、不修改**，这就是「存档」。两条规则：

- 每次「问 Worker 下一步做什么」，记三条事件：Workflow 任务的安排、开始、完成；
- Worker 回报命令，Server 记下事件，Worker 永远不能直接写历史。

### 1. 一份完整的历史

流程：健康检查、升级、等人工审批、关闭变更单。

```text
 1  WorkflowExecutionStarted     类型 ChangeWorkflow，输入 "12345"，队列 changes
 2  WorkflowTaskScheduled        ┐
 3  WorkflowTaskStarted          │ 第 1 次问：「刚启动，做什么？」
 4  WorkflowTaskCompleted        ┘ 命令：安排 health_check
 5  ActivityTaskScheduled        health_check，参数、队列 ops-dc-east、超时
 6  ActivityTaskStarted          第几次尝试，由哪个 Worker 执行
 7  ActivityTaskCompleted        结果 {healthy: true}，注明「对应第 5 条」
 8  WorkflowTaskScheduled        ┐
 9  WorkflowTaskStarted          │ 第 2 次问
10  WorkflowTaskCompleted        ┘ 命令：安排 run_upgrade
11  ActivityTaskScheduled
12  ActivityTaskStarted
13  ActivityTaskCompleted
14  WorkflowTaskScheduled        ┐
15  WorkflowTaskStarted          │ 第 3 次问
16  WorkflowTaskCompleted        ┘ 没有命令：Workflow 停在 wait_condition 上
    ……等了 3 个小时，什么都不记，也不占用任何 Worker……
17  WorkflowExecutionSignaled    收到 Signal：approve
18  WorkflowTaskScheduled        ┐
19  WorkflowTaskStarted          │ 第 4 次问
20  WorkflowTaskCompleted        ┘ 命令：安排 close_ticket
21  ActivityTaskScheduled
22  ActivityTaskStarted
23  ActivityTaskCompleted
24  WorkflowTaskScheduled        ┐
25  WorkflowTaskStarted          │ 第 5 次问
26  WorkflowTaskCompleted        ┘ 命令：结束 Workflow
27  WorkflowExecutionCompleted   结果 "done"
```

### 2. 读历史的要点

| 要点 | 说明 |
| --- | --- |
| Workflow 任务三条事件 | Scheduled 到 Started 是排队时间，间隔长说明 Worker 不够或不在线；Started 到 Completed 是执行 Workflow 代码的时间，默认 10 秒超时 |
| 没有命令的 Workflow 任务 | 第 16 条：代码停在等待处，没有下一步可做 |
| 命令和事件 | 安排 Activity → `ActivityTaskScheduled`；启动定时器 → `TimerStarted`、`TimerFired`；启动子 Workflow → `StartChildWorkflowExecutionInitiated`；结束 → `WorkflowExecutionCompleted` |
| 事件带着数据 | 输入、Activity 的参数和结果、Signal 的数据都在里面，`ActivityTaskCompleted` 用 `scheduledEventId` 指向对应的安排。所以历史里有敏感数据，需要加密，单个值有大小上限 |
| 等待不产生记录 | 第 16 到 17 条之间等了 3 小时，历史里一条都没有 |
| Activity 重试不逐次记录 | `ActivityTaskStarted` 在 Activity 最终完成或彻底失败时才写入，记着尝试次数和上次失败原因。**Activity 正在执行或重试时，历史里只有 Scheduled，看不到 Started**，要看 Pending Activities |

### 3. 不顺利时的事件

| 事件 | 含义 |
| --- | --- |
| `ActivityTaskFailed` | 重试用完或遇到不可重试的错误，`await execute_activity` 抛出异常 |
| `ActivityTaskTimedOut` | Activity 超时且不再重试 |
| `WorkflowTaskFailed` | Workflow 没注册、代码抛了未处理的异常、非确定性错误。会被反复重派，常见它反复出现 |
| `WorkflowTaskTimedOut` | Worker 领走后 10 秒内没回报，或者 sticky 队列上几秒内没人来领 |
| `WorkflowExecutionFailed` | 整个 Workflow 以失败结束 |
| `WorkflowExecutionTerminated` | 被人强制终止 |

排查规律：历史末尾反复出现 `WorkflowTaskFailed`，问题在 Workflow 代码；卡在某个 `ActivityTaskScheduled` 后面不动，问题在 Activity，去看 Pending Activities。

```bash
temporal workflow show --workflow-id change-12345                  # 按顺序列出事件
temporal workflow show --workflow-id change-12345 --output json    # 完整 JSON
temporal workflow describe --workflow-id change-12345              # 当前状态和 Pending Activities
```

### 4. 「做到哪了」靠什么记住

| | 靠什么 | 什么时候 |
| --- | --- | --- |
| 内存书签 | 暂停在 `await` 处的协程对象 | 平时：sticky 缓存让后续任务回到同一个 Worker，收到新事件后 SDK 把结果写进 Future，协程从 `await` 处继续，和 asyncio 的机制一样 |
| 持久进度 | 事件历史 | Worker 崩溃、重启、扩缩容、缓存淘汰之后：从头重放，直到某个 `await` 在历史里找不到结果，那里就是断点 |

`await` 是暂停点，不是决定下一步的地方。下一步由 `await` 之后的代码决定，历史只记录发生过的事实，每次重放靠重新执行代码把「下一步」算出来。

Workflow 协程自己不连接 Server。它停在 `await` 上之前，只是让 SDK 记下一条命令，例如「启动一个一小时的 Timer」。这次 Workflow 任务里该跑的代码都停住以后，Worker 再把命令发给 Server，然后去领别的任务。

恢复靠两件事：Server 把新事件放进下一个 Workflow 任务里，Worker 领到后，SDK 把结果写进正在等待的 Future，协程从 `await` 的下一行继续。后半步和普通 asyncio 一样。

| | `await asyncio.sleep(1)` | `await workflow.wait_condition(..., timeout=1 小时)` |
| --- | --- | --- |
| 谁负责到点 | 本机事件循环 | Server 上的 Timer |
| 协程从哪里继续 | `await` 的下一行 | `await` 的下一行 |
| 进程重启之后 | 协程没了 | Timer 还在。新 Worker 重放后继续 |

`wait_condition` 本身不产生命令，只有 `timeout` 会产生 Timer。条件由 SDK 在每次新事件进来时本地检查，例如收到 Signal 之后再看 `self.stop`。不带 `timeout`、条件也不成立时，交回的命令是空的，Server 等下一次事件再派任务。

Workflow 里的 `await` 只能等 SDK 提供的东西：Activity、定时器、条件、子 Workflow。`asyncio.sleep` 会被 SDK 转成持久化 Timer。`aiohttp`、`asyncpg` 这种真实网络调用在 Workflow 里会报错，要放进 Activity。自己写的 `async def` 如果内部没有这些等待，会一口气跑完，不会在这里暂停。

**`execute_activity` 必须 `await`**，否则只创建了协程对象，Activity 根本没有被安排。想并发执行可以先启动后等待：

```python
results = await asyncio.gather(
    workflow.execute_activity(health_check, "host-1", ...),
    workflow.execute_activity(health_check, "host-2", ...),
)

h1 = workflow.start_activity(health_check, "host-1", ...)   # 立即安排，返回句柄
r1 = await h1
```

两种写法的多个 Activity 在同一次 Workflow 任务里被安排，历史里连续出现多条 `ActivityTaskScheduled`。安排了的 Activity 都应该在 Workflow 结束前 `await`。

### 5. 换了 Worker 时的重放

重放**完全在新 Worker 本地完成**：

| 时刻 | 新 Worker 做什么 | 和 Server 交互 |
| --- | --- | --- |
| 领任务 | 发现内存里没有这个 Workflow | 拉取完整历史，长时分页 |
| 本地重放 | 执行到 `execute_activity(health_check)`，生成命令后和历史比对，对上了就**丢弃命令**，从历史取结果写进 Future，协程立刻继续 | 无 |
| 到达断点 | 某个 `await` 在历史里找不到结果 | 无 |
| 回报 | 只回报断点之后的新命令 | 一次 |

SDK 按历史里每一次 Workflow 任务的边界分批对账：每一批事件交给代码后，代码产生的命令必须和当时记下的一致。

历史属于 Workflow 执行，不属于任何 Worker。每条 `WorkflowTaskStarted`、`ActivityTaskStarted` 记着执行者身份（默认 `进程号@主机名`）。worker-a 崩溃后的历史大致是：

```text
14  WorkflowTaskScheduled        放进 worker-a 的私有队列（sticky）
15  WorkflowTaskTimedOut         ScheduleToStart：worker-a 几秒内没来领
16  WorkflowTaskScheduled        改放进普通队列 changes
17  WorkflowTaskStarted          identity：4521@worker-b
18  WorkflowTaskCompleted        worker-b 本地重放后回报：没有新命令
```

重放本身不留记录。缓存被淘汰但 Worker 还活着时，它同样会拉完整历史重放，历史里看不出区别。

历史越长，重放越慢，这是限制单个历史大小（约 5 万条事件或 50MB）的原因之一。大约超过 1 万条事件或 10MB 时，`is_continue_as_new_suggested()` 变为真。超长流程用 continue-as-new 截断后接着跑，旧 Run 的历史保留到 namespace 的保留期，见第十三节。

### 6. 平时接着走，换了 Worker 才从头

用一个每小时巡检一次的循环看这两种恢复。完整写法在第十三节，这里只留和恢复有关的几行：

```python
while not self.stop:
    await workflow.execute_activity(
        inspect_all, start_to_close_timeout=timedelta(minutes=10))
    state.rounds += 1
    try:
        await workflow.wait_condition(lambda: self.stop, timeout=timedelta(hours=1))
    except asyncio.TimeoutError:
        pass
    if workflow.info().is_continue_as_new_suggested():
        workflow.continue_as_new(state)
```

`is_continue_as_new_suggested()` 平时是假的。超时之后回到 `while`，仍是同一个 Run。它为真时，`continue_as_new` 结束当前 Run，用传进去的 `state` 开启一个新 Run。

跑了一轮半之后，Server 上的历史大致是（省略每个 Workflow 任务的三条事件）：

```text
 1  WorkflowExecutionStarted    输入 state = LoopState(rounds=0)
 5  ActivityTaskScheduled       第 1 次 inspect_all
 7  ActivityTaskCompleted       第 1 次的结果
11  TimerStarted                1 小时
12  TimerFired
16  ActivityTaskScheduled       第 2 次 inspect_all
```

**缓存还在时，不会重新调用 `run()`。** 协程对象停在 `await` 上，局部变量都在。每个 Workflow 任务只把新事件填进对应的等待，然后从那一行继续：

| Workflow 任务 | 原因 | 代码执行到哪里 |
| --- | --- | --- |
| 第 1 个 | 启动 | 进入循环，调用第 1 次 `execute_activity`，停住 |
| 第 2 个 | 第 1 次 Activity 完成 | `rounds` 从 0 变成 1，调用 `wait_condition`，停住 |
| 第 3 个 | 时间到 | 超时返回，回到循环，调用第 2 次 `execute_activity`，停住 |

第 3 个任务里的 `inspect_all` 是新的一轮，会真的执行。`rounds += 1` 每一轮只执行一次。

**缓存没了，才从头调用 `run()`。** 新 Worker 用事件 1 里的输入重新执行。每遇到一个 `await`，按调用顺序和历史对照：

| 代码 | 历史里有什么 | 实际做什么 |
| --- | --- | --- |
| 第 1 次 `execute_activity` | 已完成 | 直接用记下的结果，不再执行 `inspect_all` |
| `rounds += 1` | 不记在历史里 | 重新算一遍，0 变成 1，把内存状态补回来 |
| `wait_condition` 的 Timer | 已经 Fired | 按超时立刻返回，不会再等一小时 |
| 第 2 次 `execute_activity` | 已安排，还没有完成事件 | 不再安排一次。协程停在这个 `await` 上，等完成事件 |

「做过没有」按调用顺序认，不按函数名认。同一次 Run 里第 N 次 `execute_activity` 对应历史里第 N 个 Activity，定时器也一样。前面插入或删掉一步，序号就对不上，这就是第八节的非确定性错误。

第 2 次 Activity 还在跑时，如果执行它的 Worker 挂了：Workflow 这边继续停在那个 `await` 上；Server 等心跳超时或 `start_to_close` 超时，把同一张工单重试，尝试次数加一。正在重试时历史里只有 `ActivityTaskScheduled`，要看 Pending Activities。所有 Worker 都挂了的话，工单留在队列里，等有 Worker 来领。

等 Timer 期间所有 Worker 都挂了，不影响计时。到点后任务在队列里等，Worker 恢复后重放，从超时返回的地方继续。实际醒来的时间可能晚于一小时，需要真实时间时用 `workflow.now()`。

## 八、重放和确定性

重放时，SDK 把代码产生的命令和历史里的事件**逐条比对**，对不上就是**非确定性错误**：

- **只在重放时才会发现**，第一次执行没有历史可比，写错了也能跑通；
- **发版就是一次全量重放**，新 Worker 没有缓存，所有运行中的 Workflow 下一次推进时都用新代码重放；
- **出错后默认卡住而不是失败**，Workflow 任务被反复重派，修好代码重新部署后从断点继续。

### 1. 典型的出错过程

v1 是「健康检查 → 升级 → 等审批 → 关闭变更单」，`change-12345` 停在等审批上。v2 在健康检查前加了 `pre_check`。部署 v2 后审批通过：

| 步骤 | 发生了什么 |
| --- | --- |
| 1 | Server 记下 Signal，派一个 Workflow 任务 |
| 2 | v2 的 Worker 没有缓存，拉完整历史，从头重放 |
| 3 | 代码第一行产生命令「安排 pre_check」，历史第 5 条是「安排 health_check」，对不上 |
| 4 | 抛出非确定性错误，Server 记 `WorkflowTaskFailed` 后重派，反复失败 |

新启动的变更完全正常，出问题的只是「v1 启动、v2 接手」的执行，所以本地测试往往发现不了。

默认卡住是故意的：非确定性错误几乎都是代码问题，修好后什么都没丢。确实想让它直接失败，可以在 `@workflow.defn` 或 Worker 上用 `failure_exception_types` 列出 `NondeterminismError`，一般不建议。修复方法：回滚代码，或者用版本标记。

### 2. 哪些写法会导致对不上

**读了外部世界：**

| 写法 | 正确做法 |
| --- | --- |
| `datetime.now()`、`time.time()` | `workflow.now()` |
| `random.random()` | `workflow.random().random()` |
| `uuid.uuid4()` | `workflow.uuid4()` |
| 读环境变量、文件、数据库，调接口 | 放进 Activity |
| `time.sleep(60)` | `await asyncio.sleep(60)` 或 `await workflow.sleep(60)`，变成持久化定时器 |

**遍历顺序不固定（Python 特有）：** 字符串哈希每个进程使用不同的随机种子，同一个字符串 `set` 在不同进程里遍历顺序可能不同。`for host in {"host-a", "host-b"}` 里安排 Activity，换个进程重放顺序就变了。用 `list` 或 `sorted(...)`；`dict` 按插入顺序遍历，是确定的。

**改代码：**

| 改动 | 对运行中的旧执行是否安全 |
| --- | --- |
| 改 Activity 函数内部实现 | 安全，Activity 从不重放 |
| 改日志内容 | 安全 |
| 在已执行过的位置增删 Activity、调整顺序 | 不安全 |
| 改 Activity 的名字 | 不安全 |
| 改分支条件，导致旧执行走另一条路 | 不安全 |

SDK 主要比对**命令的类型和顺序**，Activity 参数一般不比对：改了参数不报错，但旧执行重放时用的仍是当初的结果。记法：**改 Activity 随便改，改 Workflow 要小心。**

### 3. 提前发现

| 机制 | 何时生效 | 能发现什么 |
| --- | --- | --- |
| 沙箱 | 第一次执行 | 已知的非确定性调用直接抛 `RestrictedWorkflowAccessError` |
| 死锁检测 | 第一次执行 | Workflow 代码 2 秒不交出控制权 |
| 命令比对 | 重放时 | 命令序列和历史对不上 |
| 重放测试 | 部署前主动跑 | 用生产历史在新代码上重放，发现不兼容的改动。沙箱拦不住的 set 顺序、改代码，只能靠它 |

```python
from temporalio.client import WorkflowHistory
from temporalio.worker import Replayer


async def test_replay_v1_history_on_new_code() -> None:
    with open("histories/change-12345.json") as f:
        history = WorkflowHistory.from_json("change-12345", f.read())
    await Replayer(workflows=[ChangeWorkflow]).replay_workflow(history)
```

历史用 `temporal workflow show --workflow-id <id> --output json` 导出，挑几个有代表性的放进测试目录。

### 4. 版本标记

```python
if workflow.patched("add-pre-check"):
    await workflow.execute_activity(pre_check, change_id, ...)
await workflow.execute_activity(health_check, change_id, ...)
```

新执行返回 `True` 并在历史里记一个标记；旧执行重放时历史里没有标记，返回 `False`，跳过新步骤。旧执行全部结束后删掉 `if`。

## 九、Activity 的超时和重试

### 1. 四种超时

| 超时 | 管什么 | 超时后 |
| --- | --- | --- |
| `schedule_to_start_timeout` | 从放进队列到被 Worker 领走 | **不重试**，直接失败（重试也只是放回同一个没人监听的队列） |
| `start_to_close_timeout` | **单次尝试**的执行时长 | 按重试策略重试 |
| `schedule_to_close_timeout` | 从第一次放进队列到最终完成，**包括所有重试** | 不再重试，失败 |
| `heartbeat_timeout` | 两次心跳之间的间隔 | 判定这次尝试已死，按重试策略重试 |

`start_to_close` 和 `schedule_to_close` 至少设置一个，Python SDK 强制检查；实践中 **`start_to_close` 总是要设置**。

```text
安排 ──排队──▶ 开始（第 1 次）──执行──▶ 失败 ──等待重试──▶ 排队 ──▶ 开始（第 2 次）──执行──▶ 完成
│← schedule_to_start →│← start_to_close →│                   │← s2s →│← start_to_close →│
│←──────────────────────────────── schedule_to_close ────────────────────────────────→│
                    ♥   ♥   ♥                                            ♥   ♥
                    每两次心跳之间不超过 heartbeat_timeout
```

每次重试都重新放进队列，重新计算 `schedule_to_start` 和 `start_to_close`。

| 超时 | 解决什么问题 |
| --- | --- |
| `schedule_to_start` | 发现「没人来领」，比如机房 Worker 全部下线 |
| `start_to_close` | 防止一次调用卡住不返回。超时后 Server 不会杀掉旧的那次执行，旧 Worker 没死时可能新旧两次同时在跑，所以 Activity 必须幂等 |
| `schedule_to_close` | 给整件事一个总期限，比如关闭变更单一天内必须完成 |
| `heartbeat_timeout` | 尽快发现 Worker 死了，不用等满 `start_to_close` |

### 2. 心跳携带进度

```python
@activity.defn
def run_upgrade(change_id: str, hosts: list[str]) -> None:
    details = activity.info().heartbeat_details
    start = details[0] if details else 0             # 上一次尝试报告的进度
    for i in range(start, len(hosts)):
        upgrade_host(hosts[i])
        activity.heartbeat(i + 1)                    # 已完成 i + 1 台
```

重试时从断点继续。和「每台主机一个 Activity」相比：后者进度记在历史里，UI 上看得清楚；前者历史条目少，适合几百台主机。SDK 会合并频繁的 `heartbeat()` 调用后再发送。

### 3. 重试策略

```python
RetryPolicy(
    initial_interval=timedelta(seconds=1),    # 默认 1 秒
    backoff_coefficient=2.0,                  # 默认 2
    maximum_interval=timedelta(seconds=100),  # 默认 initial_interval 的 100 倍
    maximum_attempts=0,                       # 0 表示无限，默认 0
    non_retryable_error_types=["PermissionError"],
)
```

默认间隔 1、2、4、8……100、100 秒，**无限重试**。

在 Activity 里控制重试：

```python
@activity.defn
async def close_ticket(change_id: str, result: str) -> None:
    resp = await http.post(f"/changes/{change_id}/close", json={"result": result})
    if resp.status_code in (401, 403, 404):
        raise ApplicationError(f"变更系统返回 {resp.status_code}", non_retryable=True)
    if resp.status_code == 429:
        raise ApplicationError(
            "被限流", next_retry_delay=timedelta(seconds=int(resp.headers["Retry-After"])))
    resp.raise_for_status()      # 其他错误正常重试
```

普通 Python 异常的类型名就是类名，可以写进 `non_retryable_error_types`。

Workflow 里处理最终失败：`await execute_activity` 抛出 `ActivityError`，原因在 `.cause` 里，可能是 `ApplicationError` 或某种 `TimeoutError`：

```python
try:
    await workflow.execute_activity(
        health_check, change_id, task_queue=dc_queue,
        schedule_to_start_timeout=timedelta(minutes=2),
        start_to_close_timeout=timedelta(minutes=5))
except ActivityError as e:
    if isinstance(e.cause, TimeoutError) and e.cause.type == TimeoutType.SCHEDULE_TO_START:
        await workflow.execute_activity(notify_oncall, f"{dc_queue} 没有在线的 Worker", ...)
    raise
```

### 4. 配置示例

| Activity | 超时 | 重试 | 理由 |
| --- | --- | --- | --- |
| `health_check` | `schedule_to_start` 2 分钟，`start_to_close` 5 分钟 | 最多 3 次 | 要尽快发现机房 Worker 不在线；只读，重试安全 |
| `run_upgrade` | `start_to_close` 30 分钟，`heartbeat` 60 秒 | 声明式写法可以 3 次；命令式写法 `maximum_attempts=1`，失败交给人工 | 重试次数是业务决定，取决于是否幂等 |
| `close_ticket` | `start_to_close` 30 秒，`schedule_to_close` 24 小时 | 无限次，最长间隔 5 分钟；401、403、404 不重试 | 变更系统偶尔维护，可以慢慢重试 |

### 5. 常见的配置错误

| 错误 | 后果 |
| --- | --- |
| 只设 `schedule_to_close`，不设 `start_to_close` | 一次卡住的尝试耗尽总时长，中途一次重试都没有 |
| `start_to_close` 比实际耗时短 | 每次都超时，反复重试，可能新旧尝试同时执行 |
| 长 Activity 不发心跳 | Worker 崩溃后要等满 `start_to_close` 才发现 |
| 不可恢复的错误也无限重试 | Workflow 永远卡住 |
| 路由到特定 Worker 却没设 `schedule_to_start` | Worker 下线没人知道 |

### 6. Workflow 本身的超时

Workflow 也有执行总时长、单次运行时长、Workflow 任务超时（默认 10 秒），默认不重试。一般不建议设执行总时长：超时后直接终止，不执行任何清理逻辑。业务期限用 Workflow 里的定时器表达，超时后还能收尾。

## 十、取消

### 1. 三种「停下来」的方式

| 操作 | 命令 | Workflow 代码能否收尾 | 用途 |
| --- | --- | --- | --- |
| 取消 | `handle.cancel()`、`temporal workflow cancel` | 能，收到 `asyncio.CancelledError` | 正常的业务取消 |
| 终止 | `handle.terminate()`、`temporal workflow terminate` | 不能，立即结束 | 最后手段：卡死、严重 bug。正在执行的 Activity 不会收到通知 |
| 重置 | `temporal workflow reset` | 从历史里指定的 Workflow 任务处重新执行，生成新的 Run | 修好 bug 后让流程从某一步重来 |

### 2. 取消的传递

| 步骤 | 发生了什么 | 历史 |
| --- | --- | --- |
| 1 | Client 调用 `handle.cancel()` | `WorkflowExecutionCancelRequested` |
| 2 | Workflow 代码在当前的 `await` 处抛出 `asyncio.CancelledError` | |
| 3 | 默认顺带请求取消正在等待的 Activity | `ActivityTaskCancelRequested` |
| 4 | Activity 下一次发心跳时，从响应里得知被请求取消 | |
| 5 | Activity 自己决定在哪里停下 | `ActivityTaskCanceled` |
| 6 | Workflow 在 `except` 里收尾后结束 | `WorkflowExecutionCanceled` |

**Server 不能主动打断 Activity，取消消息只能通过心跳的响应带回。** 不发心跳的 Activity 收不到取消，会跑完，结果被丢弃。

### 3. Activity 响应取消

```python
@activity.defn
def run_upgrade(change_id: str, hosts: list[str]) -> None:
    details = activity.info().heartbeat_details
    start = details[0] if details else 0
    for i in range(start, len(hosts)):
        activity.heartbeat(i)                     # 先发心跳，才能拿到取消的消息
        if activity.is_cancelled():
            raise CancelledError(f"已取消，停在 {hosts[i]} 之前")
        upgrade_host(hosts[i])                    # 一台主机要么完整升级，要么不开始
```

在安全的位置才响应取消。异步 Activity 在 `await asyncio.to_thread(...)` 处收到取消时，线程里的函数不会停，会在后台继续执行，所以调用阻塞操作的 Activity 用同步写法、在步骤之间检查更容易控制。

### 4. Workflow 收尾

```python
@workflow.run
async def run(self, req: ChangeRequest) -> str:
    try:
        ...
        return "done"
    except asyncio.CancelledError:
        await workflow.execute_activity(close_ticket, args=[req.change_id, "cancelled"], ...)
        raise                                    # 重新抛出，以「已取消」结束；吞掉则继续往下执行
```

| `cancellation_type` | 行为 |
| --- | --- |
| `TRY_CANCEL`（默认） | 请求取消 Activity，Workflow 不等它停下，立刻抛异常 |
| `WAIT_CANCELLATION_COMPLETED` | 等 Activity 确认停下后才抛异常。回滚必须等升级停下时使用 |
| `ABANDON` | 不请求取消，让 Activity 跑完 |

## 十一、Workflow ID

唯一性的原理（分片路由、分片唯一负责人、条件写入）见锁的笔记，这里讲用法。

### 1. 类型、Workflow ID、Run ID

| 名字 | 代码里是什么 | 同时能有几个 |
| --- | --- | --- |
| Workflow 类型 | `@workflow.defn` 的类，例如 `HostPatrolWorkflow` | 这个类型的 Execution 数量不限 |
| Workflow ID | 启动时传入的字符串，例如 `id="host-patrol-A"` | 同一时刻最多一个 Run 在运行。已结束的 Run 在保留期内还能查到 |
| Run ID | Server 生成的 UUID | 每次执行一个。重新启动、continue-as-new、reset 都是新的 Run ID |

对照 Jenkins：Jenkinsfile 是 Workflow 类型；为某台服务建的那条 pipeline 是 Workflow ID；这条 pipeline 的第 1 次、第 2 次构建是 Run ID。有两处不一样：没有正在运行或仍在保留期内的 Run 时，Server 上并不存在这个 Workflow ID 这份配置；同一个 Workflow ID 不能同时跑两次。

```python
await client.start_workflow(HostPatrolWorkflow.run, "A", id="host-patrol-A", task_queue="patrol")
await client.start_workflow(HostPatrolWorkflow.run, "B", id="host-patrol-B", task_queue="patrol")
# host-patrol-A 还在运行时再启动一次：WorkflowAlreadyStartedError
```

不带 Run ID 时，操作的是最新的 Run：`client.get_workflow_handle("change-12345")`。

Execution 都是某一次调用产生的，Server 不会自己冒出一个来：

| 触发方式 | 谁触发 | 例子 |
| --- | --- | --- |
| `start_workflow`、signal-with-start、update-with-start | Client | 派发器用 `run_id` 启动 |
| Schedule | Server 到点启动。调度本身由 Client 创建一次 | 每小时一份报表 |
| 子 Workflow | 父 Workflow | 每台主机一个子流程 |
| continue-as-new | Workflow 自己 | 结束当前 Run，用新 Run 接着跑 |
| reset | 人，通过命令行或 Web UI | 修好之后从某个事件重新执行 |
| Workflow 级重试 | Server | 失败后自动开新 Run。默认关闭 |

常驻循环、按实体懒启动、Schedule 三种写法见第十三节。本项目目前每次调用 Agent 用一个新的 `run_id`，跑完即结束。

### 2. 业务唯一键做 ID，启动天然幂等

```python
try:
    await client.start_workflow(ChangeWorkflow.run, req, id=f"change-{req.change_id}", task_queue="changes")
except WorkflowAlreadyStartedError:
    pass                                         # 已经在跑了，视为成功
```

Client 不确定上次是否成功时，用同一个 ID 重发即可。ID 用随机值，重试就会启动两份。

### 3. 两个策略

| 情况 | 策略 | 选项 | 场景 |
| --- | --- | --- | --- |
| 同一 ID 正在运行时又来启动 | `id_conflict_policy` | `FAIL`（默认） | 幂等启动 |
| | | `USE_EXISTING` | 有就用现成的，比如每台主机一个常驻巡检流程 |
| | | `TERMINATE_EXISTING` | 新请求替换旧请求，比如配置推送只关心最新一次 |
| 同一 ID 已结束后又来启动 | `id_reuse_policy` | `ALLOW_DUPLICATE`（默认） | 可以重复执行 |
| | | `ALLOW_DUPLICATE_FAILED_ONLY` | 成功后不能再执行，失败或取消后可以重跑 |
| | | `REJECT_DUPLICATE` | 一次性的事 |

已结束的执行只保留到 namespace 的保留期，过期后同一 ID 无论什么策略都能再启动。要求永远不重复时，还要在自己的数据库里记录。

### 4. signal-with-start 和资源级互斥

`start_workflow(..., start_signal="...", start_signal_args=[...])`：不存在就创建并送入这条 Signal，存在就只把 Signal 送给正在运行的那个。一次请求完成，见第十二节。

资源级互斥的常见做法：每台主机一个专门排队的 Workflow，ID 是主机名（如 `host-lock-db-01`），变更用 signal-with-start 发「申请」，它每次放行一个，用完发「释放」。同一个 ID 同时只有一个执行，这个排队 Workflow 在集群里天然唯一。

### 5. ID 怎么起

- 业务前缀加业务主键：`change-12345`、`host-patrol-db-01`；
- 唯一性的范围是一个 namespace；
- 不放敏感信息，ID 会出现在 UI、日志和命令行输出里。

## 十二、Signal、Query 和 Update

运行中的 Workflow 有三种交互。第三节 `confirm_shipped` 就是 Signal。

| | Signal | Query | Update |
| --- | --- | --- | --- |
| 做什么 | 通知一件事已经发生 | 读当前状态 | 修改状态，并拿到结果 |
| 进不进历史 | 进。Server 先记下，再交给 Workflow | 不进 | 验证通过之后才进 |
| Worker 不在线 | 照样收下，恢复后处理 | 调用失败 | 调用方等到超时 |
| 返回值 | 没有。Server 收下即返回 | 有 | 有，也可以当场拒绝 |
| 来早了 | 先存着，代码走到 `wait_condition` 时直接用 | | 由验证函数决定拒不拒绝 |

```python
@workflow.signal
def approve(self, approval: Approval) -> None:
    self.approval = approval

@workflow.query
def stage(self) -> str:
    return self.stage

@workflow.update
def approve_now(self, approval: Approval) -> str:
    self.approval = approval
    return "accepted"

@approve_now.validator
def validate_approve_now(self, approval: Approval) -> None:
    if self.stage != "waiting_approval":
        raise ValueError(f"当前阶段是 {self.stage}")
```

```python
await handle.signal(ChangeWorkflow.approve, approval)
stage = await handle.query(ChangeWorkflow.stage)
result = await handle.execute_update(ChangeWorkflow.approve_now, approval)
```

Query 不能修改状态。Update 的验证函数在写入历史之前执行，抛出异常则这次 Update 被拒绝，历史里不会留下「已接受」。

### 1. 什么时候用 Signal

| 问题 | 用 Signal | 用 Update |
| --- | --- | --- |
| 发送方要不要立刻知道结果 | 不要，送到即可 | 要，页面上要显示成功或失败 |
| Worker 全挂了，还要不要收下 | 要 | 可以让调用方超时 |
| 发送方是谁 | 外部系统、另一个 Workflow | 正在等反馈的人 |

常见的 Signal 场景：

- 外部回调和事件。Webhook 要在几秒内返回，不能等 Workflow 处理完。告警、消息队列里的消息也一样。
- 通知「某件事已经发生」。货已发出、外部审批系统已经批准。事情已经发生了，拒绝没有意义；Workflow 还没走到那一步，就先存着。
- Workflow 之间通信。一个 Workflow 可以给另一个发 Signal。需要带回结果时，在 Activity 里用 Client 发 Update。
- 把高频事件汇到一个 Execution 里，攒一批再处理。

审批人在页面上点「批准」，用 Update：阶段不对可以当场拒绝。公司的变更系统审批通过后回调 Webhook，用 Signal：记下就返回。

### 2. signal-with-start

两条告警几乎同时到达、由两个进程分别处理时，下面这种先查再创建会丢第二条：

```python
async def on_alert(alert):
    handle = client.get_workflow_handle(f"host-patrol-{alert.host}")
    try:
        await handle.signal(HostPatrolWorkflow.new_alert, alert)   # Server 说不存在
    except RPCError:
        await client.start_workflow(                              # 这期间另一个进程也来创建
            HostPatrolWorkflow.run, alert,
            id=f"host-patrol-{alert.host}", task_queue="patrol")
```

检查和创建中间隔着一次网络往返。另一个进程可以在这段时间里做同样的检查，后创建的那个会收到 `WorkflowAlreadyStartedError`，它带上的告警没有送进去。`await` 是协程交出去的地方，不是锁。`asyncio.Lock` 只在一个进程里有效，管不到另一台机器上的副本。

signal-with-start 是 Server 的一个 API，不用自己实现。Python SDK 就是 `start_workflow` 的两个参数：

```python
await client.start_workflow(
    HostPatrolWorkflow.run,
    alert.host,
    id=f"host-patrol-{alert.host}",
    task_queue="patrol",
    id_conflict_policy=WorkflowIDConflictPolicy.USE_EXISTING,
    start_signal="new_alert",
    start_signal_args=[alert],
)
```

同一次请求里完成「没有就创建，并且带上这条 Signal；已经在跑就只追加 Signal」。两个请求都会成功，两条告警都在历史里，按到达顺序排列。同一台主机的告警由这一个 Execution 按顺序处理，不同主机是不同的 Workflow ID，彼此并行。

竞态的其他处理办法（锁、条件更新、单一写入者）放在待写的锁笔记里。同一个 Workflow ID 同时只有一个 Run，用的就是单一写入者。

### 3. Workflow 之间发 Signal

```python
handle = workflow.get_external_workflow_handle_for(
    HostLockWorkflow.run, f"host-lock-{host}")
await handle.signal(HostLockWorkflow.release, change_id)
```

发送方的历史里会记下「已发起」，接收方的历史里会记下这条 Signal。只能发给还没结束的 Execution。

## 十三、定时器、子 Workflow、continue-as-new

### 1. 定时器

`await asyncio.sleep(...)` 和 `await workflow.sleep(...)` 在 Workflow 里都是 Server 上的 Timer。`wait_condition` 的 `timeout` 也是。到点后 Server 写入 `TimerFired`，再派一个 Workflow 任务。等待期间不占 Worker。

业务截止时间放在 Workflow 里用定时器表达。第九节说过，不建议用 Workflow 的执行总时长做业务期限，那个超时不会进到收尾代码。

```python
try:
    await workflow.wait_condition(lambda: self.approval is not None, timeout=timedelta(days=3))
except asyncio.TimeoutError:
    await workflow.execute_activity(close_ticket, args=[change_id, "expired"], ...)
```

### 2. 子 Workflow

子 Workflow 是另一个 Execution，有自己的历史和重试。父 Execution 的历史里只保留「启动了谁、结果是什么」。适合按实体拆开，例如一次变更里每台主机一个子流程。

```python
await workflow.execute_child_workflow(
    UpgradeHostWorkflow.run,
    host,
    id=f"{workflow.info().workflow_id}-{host}",
)
```

不指定 ID 时，SDK 会生成确定性的 ID。自己指定时用父 Workflow ID 加业务键。`workflow.uuid4()` 在重放时是稳定的；普通 `uuid.uuid4()` 不行。

父 Execution 结束时，子 Execution 怎么处理由 `parent_close_policy` 决定，默认是终止：

| 策略 | 父 Execution 结束之后 |
| --- | --- |
| `ParentClosePolicy.TERMINATE` | 终止子 Execution。默认 |
| `ParentClosePolicy.REQUEST_CANCEL` | 请求取消，子 Workflow 可以走自己的收尾 |
| `ParentClosePolicy.ABANDON` | 子 Execution 继续跑 |

continue-as-new 会结束当前 Run。默认策略下，还没完成的子 Workflow 会被终止。要等它们结束，再 continue-as-new。

### 3. continue-as-new

历史会一直增长的 Execution，在建议截断时结束当前 Run，用一份显式的状态开启新 Run。Workflow ID 不变，Run ID 是新的。

```python
if workflow.info().is_continue_as_new_suggested():
    await workflow.wait_condition(workflow.all_handlers_finished)
    workflow.continue_as_new(state)
```

`continue_as_new` 会结束当前 Run，它后面的代码不再执行。`all_handlers_finished` 用来先处理完已经收到、还没跑完的 Signal 和 Update。

旧 Run 的状态是 `ContinuedAsNew`，历史保留到 namespace 的保留期，Web UI 里可以沿 Run 链往前翻。指定 Run 时：

```bash
temporal workflow show --workflow-id inspection-loop --run-id <旧的 Run ID>
```

恢复只重放当前这个 Run。新 Run 的第一条 `WorkflowExecutionStarted` 里带着传过去的 `state`，重放从这里开始。旧 Run 已经结束，不会为了恢复再重放。所以继续运行还要用到的信息，都要放进 `state`。

旧 Run 如果是以失败结束的，它没有执行 continue-as-new，也就没有下一个 Run。那是一次普通的失败：看历史、修代码，再用 reset 从某个事件重来，或者重新启动。

需要永久保留的业务记录写在自己的数据库里。Temporal 的历史，包括已经 continue-as-new 的 Run，都只保留到 namespace 的保留期。

它主要用来截断历史。附带一个效果：新 Run 的历史是空的，可以改由新版本的 Worker 接着跑，不用再兼容旧历史。版本升级一节再写。

### 4. 一直运行的流程怎么启动

也是某一次调用启动的，之后自己跑下去。按要不要在两轮之间保留状态来选：

| 做法 | 适合 | 怎么启动 |
| --- | --- | --- |
| signal-with-start | 每个实体一个，由事件驱动，例如每台主机的告警 | 第一次事件到达时创建，之后都是 Signal |
| 循环，加上 continue-as-new | 全局一个，两轮之间要保留状态，或者要接收 Signal | 部署时按固定 Workflow ID 启动一次 |
| Schedule | 每一轮互不相关，例如每小时一份报表 | 创建一次调度，到点由 Server 启动一个短命的 Execution |

循环的写法：

```python
@dataclass
class LoopState:
    rounds: int = 0

@workflow.defn
class InspectionLoopWorkflow:
    def __init__(self) -> None:
        self.stop = False

    @workflow.signal
    def request_stop(self) -> None:
        self.stop = True

    @workflow.run
    async def run(self, state: LoopState) -> None:
        while not self.stop:
            await workflow.execute_activity(
                inspect_all, start_to_close_timeout=timedelta(minutes=10))
            state.rounds += 1
            try:
                await workflow.wait_condition(lambda: self.stop, timeout=timedelta(hours=1))
            except asyncio.TimeoutError:
                pass
            if workflow.info().is_continue_as_new_suggested():
                workflow.continue_as_new(state)
```

部署脚本每次发布都可以执行。固定 ID 加上 `USE_EXISTING`：第一次创建，以后发现已经在跑就返回现有的那个。

```python
await client.start_workflow(
    InspectionLoopWorkflow.run,
    LoopState(),
    id="inspection-loop",
    task_queue="patrol",
    id_conflict_policy=WorkflowIDConflictPolicy.USE_EXISTING,
)
```

`while` 不会占着 Worker。每一轮停在 `await` 上就把 Workflow 任务交回去了。那一小时是 Server 上的 Timer。

每一轮互不相关时，用 Schedule，不用自己写循环：

```python
await client.create_schedule(
    "hourly-inspection",
    Schedule(
        action=ScheduleActionStartWorkflow(
            InspectionWorkflow.run,
            id="hourly-inspection",
            task_queue="patrol",
        ),
        spec=ScheduleSpec(intervals=[ScheduleIntervalSpec(every=timedelta(hours=1))]),
    ),
)
```

每次启动的 Workflow ID 会在给定的 ID 后面加上这次的计划时间，所以不会和上一次冲突。上一轮还没跑完时怎么处理，由 overlap policy 决定，默认是跳过这一次。Web UI 里可以暂停调度，也可以立刻触发一次。

### 5. 等待期间 Worker 挂了

| 在等什么 | 谁挂了 | 结果 |
| --- | --- | --- |
| Timer、`wait_condition` | 全部 Worker | Timer 照样到点，任务在队列里等。恢复后重放，从返回处继续。醒来可能晚于预定时间 |
| Activity | 正在执行它的 Worker | 心跳超时或 `start_to_close` 之后，同一张工单重试。Workflow 一直停在那个 `await` 上，直到最终成功或最终失败 |
| Workflow 和 Activity 在同一个进程里 | 这个进程 | 两边分开恢复。Workflow 任务大约 10 秒没人领，就转到别的 Worker 重放。Activity 要等心跳或 `start_to_close` |

执行时间长的 Activity 要配心跳超时，否则要等满 `start_to_close` 才知道执行者已经不在了。配置见第九节。

## 十四、一次执行在组件之间怎么流转

```mermaid
sequenceDiagram
    autonumber
    participant C as 订单 API
    participant FE as Frontend
    participant H as History
    participant M as Matching
    participant W as Worker（v2）
    C->>FE: StartWorkflow（ID = order-881，queue = orders-v2）
    FE->>H: 创建执行
    H->>H: 写入 WorkflowExecutionStarted
    H->>M: 放入一个 Workflow Task
    W->>M: 长轮询自己的 task queue（经 Frontend）
    M-->>W: Workflow Task
    W->>W: 执行 Workflow 代码，直到 await execute_activity(reserve_inventory)
    W->>H: 回报命令：ScheduleActivityTask
    H->>H: 写入 ActivityTaskScheduled
    H->>M: 放入一个 Activity Task
    M-->>W: Activity Task
    W->>W: 执行 reserve_inventory，期间定时发送心跳
    W->>H: ActivityTaskCompleted（结果）
    H->>H: 把结果写入历史
    H->>M: 放入新的 Workflow Task
    M-->>W: Workflow Task（优先交给缓存了这个 Workflow 的 Worker）
    W->>W: 从 await 处继续，执行到下一个 Activity
```

## 十五、看图时要抓住的五点

1. **Temporal Server 从不运行业务代码。** 它只保存状态、派发任务。调接口、写数据库都发生在 Worker 里。连接方向也是 Worker 主动去拉任务，Temporal 不会反向连进 Worker，所以 Worker 只需要放行对外的连接。
2. **两种任务：**
   - Workflow Task：执行编排逻辑，决定下一步，返回「命令」。必须确定性，而且要很快。
   - Activity Task：真正干活。可以很慢，可以失败重试。
3. **`await` 不是一个线程在等。** Workflow 执行到 `await` 时，Worker 把这次 Workflow Task 交回去就结束了，状态都在 History 里。等三天也不占用任何线程和内存。
4. **平时不需要重放。** Worker 会在内存里缓存执行到一半的 Workflow（sticky 缓存），后续的 Workflow Task 优先交给同一个 Worker，直接从 `await` 处继续。只有换了 Worker（崩溃、扩缩容、缓存被淘汰）才从头重放。
5. **版本隔离可以靠 task queue。** v2 和 v1 监听不同的队列：新任务只派给新版本，正在执行的旧任务由旧版本 Worker 跑完。不会出现「旧任务的历史拿新代码重放、对不上」的问题。

## 十六、代价和约束

| 约束 | 说明 |
| --- | --- |
| 运维 | 要多运维一个服务端，它依赖一个数据库 |
| 确定性 | Workflow 代码不能直接做 I/O、不能读系统时间和随机数，要用 SDK 提供的接口。开发者需要适应 |
| 历史体积 | 单个 payload 默认上限约 2MB，单个历史约 50MB 或 5 万个事件。大数据放外部存储，历史里只传引用；超长流程用 continue-as-new 截断历史后接着跑 |
| 敏感数据 | 历史里会保存 Activity 的输入输出，需要配置 Payload Codec 加密 |
| 版本升级 | 修改 Workflow 逻辑时，要保证正在运行的旧任务还能正确重放：用新的 task queue，或者用 SDK 的版本标记（patching） |

## 十七、待学习

- 版本升级：task queue 隔离与 patching，以及失败后的补偿
- 测试：时间跳跃的测试环境。用历史做重放测试的写法见第八节
- Payload Codec 与 Codec Server
- Worker 调优：并发数、缓存大小

## 十八、在本项目中的使用

组件怎么连，见第五节「业务侧全图」。受理、outbox、状态投影这些业务规则，讨论到业务时再写。
