# 08 Python 并发：进程、线程、协程

[返回目录](README.md)

> 以 Python 为主，对照 Go 和 Java。示例代码里注释写的是预期输出，具体数字取决于机器。

## 一、术语

| 中文 | 英文 | 一句话 |
| --- | --- | --- |
| 进程 | process | 资源的容器：独立的内存、打开的文件、进程号 |
| 线程 | thread | 进程里的一条执行流，CPU 真正执行的是线程 |
| 协程 | coroutine | 程序自己实现的「可暂停的函数」，内核不知道它的存在 |
| 并发 | concurrency | 多个任务都在进行中，可以交替执行。一个厨师来回照看几口锅 |
| 并行 | parallelism | 多个任务在同一时刻真正同时执行。几个厨师，每人一口锅 |
| 事件循环 | event loop | 协程的调度器 |
| 全局解释器锁 | GIL（Global Interpreter Lock） | 同一个 Python 进程里，同一时刻只有一个线程能执行 Python 字节码 |
| 线程池、进程池 | thread pool、process pool | 预先创建好固定数量的线程或进程，任务排队领取 |
| 上下文切换 | context switch | 从一个执行单位换到另一个 |
| 抢占式、协作式 | preemptive、cooperative | 被强行换下；只在主动让出时切换 |
| 阻塞、非阻塞 | blocking、non-blocking | 调用后要等结果才返回；立即返回 |
| 同步、异步 | synchronous、asynchronous | 顺序等待结果；不等结果，完成后再通知 |
| I/O 密集型、CPU 密集型 | I/O-bound、CPU-bound | 时间主要花在等待上；时间主要花在计算上 |
| 竞态条件 | race condition | 结果取决于多个执行单位的先后顺序 |
| 互斥锁、死锁 | mutex、deadlock | 同一时刻只允许一个持有者；互相等待对方的锁 |

## 二、进程、线程、协程

### 1. 三者对比

| | 进程 | 线程 | 协程 |
| --- | --- | --- | --- |
| 本质 | 资源的容器 | 进程里的执行流，共享进程的内存和文件，各有自己的栈 | 用户态的可暂停函数 |
| 由谁调度 | 内核 | 内核 | 程序里的事件循环 |
| 怎么切换 | 抢占式 | 抢占式 | 协作式，只在 `await` 处让出 |
| 切换开销 | 大：要切换内存映射 | 中：微秒级，要进内核 | 小：相当于一次函数调用 |
| 内存开销 | 大 | 每个线程的栈默认预留 8MB 虚拟内存 | 几 KB |
| 隔离性 | 一个进程崩溃不影响其他进程 | 一个线程段错误，整个进程崩溃 | 一个协程卡住，同一线程上所有协程都卡住 |

**进程是资源的单位，线程是执行的单位。** 每个进程至少有一个主线程。类比：进程是一间办公室，有桌子、文件柜、电话；线程是在里面干活的人。办公室本身不干活，至少要有一个人。

在 Linux 内核眼里，进程和线程都叫「任务」，都由 `clone()` 创建，区别只是共享哪些资源：什么都不共享就是新进程，共享内存和文件就是新线程。`ps -eLf` 能看到每个线程，各有一个 LWP 编号。

### 2. 子进程、子线程、子协程

| | 是否有正式的父子关系 | 说明 |
| --- | --- | --- |
| 子进程 | 有 | 父进程 `fork()` 出子进程，子进程通常再 `exec()` 换成要运行的程序，`subprocess.run` 背后就是这个过程。子进程退出后父进程要 `wait()` 回收，否则留下僵尸进程；父进程先死，子进程过继给 1 号进程。容器里的 1 号进程要负责回收僵尸进程，很多镜像用 `tini` 做 1 号进程就是这个原因 |
| 子线程 | 没有，只是口头叫法 | 线程之间是平级的。主线程只是第一个线程，它从 `main` 返回，整个进程结束 |
| 子协程 | asyncio 里没有严格的父子关系 | `await child()` 是在调用方的 Task 里顺序执行，像普通函数调用；`create_task` 创建的 Task 默认独立。Python 3.11 的 `asyncio.TaskGroup` 最接近「子协程」：组会等所有 Task 完成，其中一个失败，其他的被自动取消，这叫「结构化并发」 |

子进程和线程的区别：

| | 子进程 | 线程 |
| --- | --- | --- |
| 内存 | `fork()` 时得到父进程内存的副本，之后各改各的 | 和同一进程的其他线程共享内存 |
| 通信 | 管道、套接字、共享内存 | 直接读写同一个变量，要加锁 |
| 崩溃影响 | 只影响自己 | 整个进程一起崩 |
| 查看 | `ps -ef`，有自己的 PID | `ps -eLf` 或 `ps -L -p <pid>` |

### 3. 为什么设计成三层

在**隔离、共享、开销**三者之间取舍：

- **进程**为了隔离：一个程序崩了不连累别人，彼此看不到对方的内存。代价是重，通信要借助额外机制。
- **线程**为了在同一个程序里做多件事，还能直接共享内存。代价是要加锁，一个线程出错整个进程崩溃。
- **协程**为了应付海量等待：一万个网络连接，大部分时间都在等数据，每个连接一个线程撑不住，协程每个只占几 KB。代价是一个阻塞调用会卡住全部协程。

### 4. 例子：Nginx

```text
$ ps -ef | grep nginx
root      1234     1  nginx: master process /usr/sbin/nginx
www-data  1235  1234  nginx: worker process
www-data  1236  1234  nginx: worker process
```

- master 和 worker 都是进程，worker 是 master 的子进程，数量通常等于 CPU 核数。
- 每个 worker 基本是单线程的，跑一个事件循环，用 `epoll` 同时盯着成千上万个连接。这和 asyncio 是同一种思路，只是用 C 写的回调和状态机实现。
- 连接是 socket，即文件描述符，不是线程也不是协程。

```bash
ss -tnp | grep nginx              # nginx 的 TCP 连接
ls /proc/1235/fd | wc -l          # 某个 worker 打开的文件描述符数量
ps -L -p 1235                     # 某个 worker 的线程数，通常是 1
```

早期 Apache 是每个连接一个进程或线程，连接数到一万就撑不住，这就是 C10K 问题。Nginx 用「少量进程 + 每个进程一个事件循环」解决了它。

### 5. CPU 的「1 核 2 线程」

- 核：一个物理计算单元。
- 1 核 2 线程：超线程（SMT）。一个物理核里有两套寄存器和状态，共用计算部件，操作系统看到 2 个逻辑 CPU。一个线程等内存数据时，另一个用空闲的计算部件。通常提升 15% 到 30%，不是翻倍。
- 硬件线程数 = 同一时刻最多能真正同时执行多少个软件线程。软件线程可以有成千上万个，由内核轮流安排。

```bash
lscpu | grep -E "^CPU\(s\)|Thread|Core"     # Linux
sysctl -n hw.physicalcpu hw.logicalcpu      # macOS；Apple Silicon 没有超线程，两个数相同
```

## 三、内核怎么调度线程

**主动让出（自愿切换），大多数情况：** 读写磁盘或网络、`sleep`、等锁，线程自己进入睡眠。

**被强行换下（非自愿切换）：** 时间片用完（几毫秒）、更高优先级的线程被唤醒、硬件中断。

**下一个让谁跑：** 默认调度器追求公平，给每个线程记一笔虚拟运行时间，累计跑得最少的优先，`nice` 值调整权重。Linux 6.6 起默认调度器从 CFS 换成 EEVDF，在公平的基础上兼顾响应延迟。

```bash
grep ctxt /proc/<pid>/status
# voluntary_ctxt_switches:     主动让出次数，多说明经常在等 I/O
# nonvoluntary_ctxt_switches:  被强行换下次数，多说明 CPU 不够用
```

**k8s 的 CPU limit：** limit 0.5 核表示每 100 毫秒里，容器所有线程合计最多跑 50 毫秒，用完就挂起到下一个周期。多线程程序可能前十几毫秒就用光额度，表现为偶发延迟毛刺。容器内 `/sys/fs/cgroup/cpu.stat` 的 `nr_throttled` 记录被限流次数。

## 四、GIL

### 1. 为什么存在

CPython 用引用计数管理内存，每个对象内部有一个计数器：

```python
a = [1, 2, 3]     # 引用计数 = 1
b = a             # 引用计数 = 2
del a             # 引用计数 = 1
del b             # 引用计数 = 0，内存立即释放
```

两个线程同时给同一个对象的计数加 1，「读出、加一、写回」交错执行，计数会少 1，对象会在还有人用时被提前释放，程序崩溃。

| 步骤 | 线程 1 | 线程 2 | 计数器 |
| --- | --- | --- | --- |
| 1 | 读到 1 | | 1 |
| 2 | | 读到 1 | 1 |
| 3 | 写回 2 | | 2 |
| 4 | | 写回 2 | 2，正确值应该是 3 |

解决办法：给每个对象单独加锁（单线程变慢、容易死锁），或者整个解释器一把大锁。CPython 在 1990 年代选了后者，就是 GIL。大量 C 扩展都在「有 GIL 保护」的前提下编写，所以一直沿用。

### 2. 锁住的是什么

不是你的变量，也不是线程，而是**执行 Python 字节码的资格**。

```python
import dis

n = 0

def inc() -> None:
    global n
    n += 1

dis.dis(inc)
# LOAD_GLOBAL   n
# LOAD_CONST    1
# BINARY_OP     +=
# STORE_GLOBAL  n       （大致如此，不同版本略有差异）
```

线程执行字节码必须持有 GIL。同一个进程里，任一时刻最多一个线程在执行字节码。

### 3. 什么时候释放，程序怎么知道

释放点是**写死在代码里的**，不是程序自动识别：

| 情况 | 机制 |
| --- | --- |
| 阻塞 I/O、`sleep`、等子进程 | CPython 用 C 实现这些函数时，在系统调用前后手工释放和重新获取 GIL |
| C 扩展的大计算：numpy、`zlib` 和 `hashlib` 处理大块数据 | 同上，由扩展库的作者写死 |
| 持有超过约 5 毫秒 | 唯一的自动机制：等待中的线程等满 5 毫秒后设置「请交出 GIL」标志，运行中的线程执行字节码时检查到就交出，交给正在等的线程 |

```c
Py_BEGIN_ALLOW_THREADS              /* 释放 GIL */
n = recv(sock_fd, buf, len, 0);     /* 阻塞的系统调用 */
Py_END_ALLOW_THREADS                /* 重新抢 GIL */
```

推论：

- 只有一个线程时，没有人设置标志，它一直持有 GIL，没有额外开销。
- 纯 Python 代码没法自己释放 GIL，只能通过调用这类函数间接释放。
- C 扩展在阻塞调用期间忘了释放 GIL，同一进程的所有线程都会卡住，5 毫秒规则也管不了。

**判断方法：这段时间 CPU 在执行谁的代码？**

| 这段时间在发生什么 | 需要 GIL 吗 | 例子 |
| --- | --- | --- |
| 解释器在执行 Python 字节码 | 需要 | `while True: pass`、纯 Python 循环 |
| 线程在内核里睡眠或等 I/O | 不需要 | `time.sleep`、等网络、等子进程结束 |
| 另一个进程在计算 | 和本进程的 GIL 无关 | `subprocess` 调用的 Go 程序 |
| C 库在做不碰 Python 对象的计算 | 不需要 | numpy 矩阵运算；`ctypes` 调用的外部函数，默认释放 GIL |

### 4. 为什么只有一个线程在跑，还算并发

大多数服务程序绝大部分时间在等待，而等待不需要 GIL。一个 HTTP 请求：执行 Python 代码约 2 毫秒，等数据库约 98 毫秒。

```text
I/O 密集：等待期间不持有 GIL，多个线程的等待可以重叠

线程 1  ▓──────────等数据库──────────▓
线程 2   ▓──────────等数据库──────────▓
线程 3    ▓──────────等数据库──────────▓
        ▓ = 持有 GIL 执行 Python 代码
        ─ = 等待，不持有 GIL

CPU 密集：一直需要 GIL，只能轮流

线程 1  ▓▓▓▓▓      ▓▓▓▓▓      ▓▓▓▓▓
线程 2       ▓▓▓▓▓      ▓▓▓▓▓      ▓▓▓▓▓
```

**Python 多线程能并发，但执行 Python 代码时不能并行。**

| 场景 | 多线程有没有用 |
| --- | --- |
| 8 个线程各发一个 HTTP 请求，或各 SSH 到一台主机 | 有用，接近 8 倍 |
| 8 个线程跑纯 Python 计算循环 | 没用，甚至略慢 |
| 8 个线程用 numpy 做大矩阵运算 | 有用 |
| 8 个线程各启动一个 Go 程序做计算 | 有用，Go 进程不受 GIL 影响 |
| 8 个进程跑纯 Python 计算循环 | 有用，最多到 CPU 核数 |

### 5. 两层调度：进程之间互不影响

**GIL 是每个进程各自一把。** 线程执行 Python 代码要同时满足：操作系统把它安排到了 CPU 核上，并且它拿到了所在进程的 GIL。

```text
操作系统调度器：把所有进程的所有线程，轮流安排到 CPU 核上
│
├── 进程 A：python a.py                 拥有 GIL_A
│   ├── 主线程：while True              ┐ 两个线程抢 GIL_A，
│   └── 线程 2：Python 代码             ┘ 同一时刻只有一个能执行 Python
│
└── 进程 B：另一个终端的 python b.py     拥有 GIL_B
    └── 主线程                          和 GIL_A 无关，可以同时在另一个核上跑
```

两个进程之间唯一的影响是共用 CPU 核：只有 1 个核时由操作系统轮流安排，多核时各占一个核全速运行。

用 `top` 验证：

```bash
# 两个终端各跑一个：top 里两个 python 进程各占约 100%（100% = 一个核）
python3 -c "while True: pass"

# 一个进程、两个空转线程：top 里只有一个 python 进程，合计约 100%，不是 200%
python3 -c "
import threading
def spin():
    while True: pass
threading.Thread(target=spin).start()
spin()
"
```

用计时对比线程和进程：

```python
import threading
import time
from concurrent.futures import ProcessPoolExecutor


def burn(_: int = 0) -> None:
    sum(range(50_000_000))           # 纯计算，大约 1 秒


def timed(label: str, fn) -> None:
    t0 = time.perf_counter()
    fn()
    print(f"{label}: {time.perf_counter() - t0:.1f}s")


def two_threads() -> None:
    ts = [threading.Thread(target=burn) for _ in range(2)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()


def two_processes() -> None:
    with ProcessPoolExecutor(max_workers=2) as pool:
        list(pool.map(burn, range(2)))


if __name__ == "__main__":           # macOS 上用多进程必须加这一行
    timed("顺序执行两次", lambda: (burn(), burn()))   # 2.0s
    timed("两个线程", two_threads)                    # 2.0s，没有变快
    timed("两个进程", two_processes)                  # 1.0s，快了一倍
```

### 6. 空转的线程不会把别人完全饿死

一个线程跑 `while True: pass` 时，其他线程**仍然能**执行 Python 代码，因为空转线程每 5 毫秒会被要求交出 GIL，大家轮流执行：

```python
import threading
import time

t0 = time.perf_counter()


def spin() -> None:
    end = time.perf_counter() + 3
    while time.perf_counter() < end:
        pass


def ticker() -> None:
    for i in range(6):
        print(f"tick {i}  {time.perf_counter() - t0:.2f}s")
        time.sleep(0.5)


threading.Thread(target=spin).start()
ticker()
# tick 基本按时出现：0.00s、0.50s、1.00s……每次可能晚几毫秒
```

但线程之间仍然会互相卡住：

| 情况 | 结果 |
| --- | --- |
| 线程 A 拿着锁不放，线程 B 也要这把锁 | B 一直等；互相等对方的锁就是死锁 |
| C 扩展长时间调用期间不释放 GIL | 同一进程所有线程卡住 |
| 计算型线程和 I/O 型线程混在一起 | I/O 线程每次收到数据可能要等最多 5 毫秒才拿回 GIL |

### 7. 最常见的误解：有 GIL 所以线程安全

GIL 保护的是**解释器自己记账用的结构**：引用计数、内存分配器、列表内部的数组、字典内部的哈希表。两个线程同时对同一个列表 `append`，有 GIL 时列表结构不会被破坏。

GIL **不保护由多个操作组成的业务逻辑**。`n += 1` 是四条字节码，线程可能在读和写之间被切走：

```python
import threading
import time

balance = 0


def deposit() -> None:
    global balance
    for _ in range(1000):
        current = balance        # 读
        time.sleep(0)            # 释放 GIL，制造一个切换点
        balance = current + 1    # 写回：可能覆盖别的线程刚写的值


threads = [threading.Thread(target=deposit) for _ in range(4)]
for t in threads:
    t.start()
for t in threads:
    t.join()

print(balance)   # 期望 4000，实际远小于 4000
```

用 `threading.Lock` 把读、改、写包起来，结果稳定为 4000。

| GIL 能保证 | GIL 不能保证 |
| --- | --- |
| 单个操作不会把对象弄坏：`lst.append(x)`、`d[k] = v` | 多个操作作为整体不被打断：`n += 1`、`if k not in d: d[k] = 1`、`b = get(); set(b - 30)` |
| 程序不会因为多线程而崩溃 | 业务结果正确 |

类比：GIL 保证两个柜员同时写账本时账本不会被撕坏，但不保证两人「先看余额、再写新余额」时余额算得对。

**结论：** 性能上，除了纯 Python 的计算密集型代码，可以基本不在意 GIL；正确性上，有没有 GIL，共享数据都要自己加锁。

### 8. 能不能去掉 GIL

- 2016 年的 Gilectomy 项目尝试移除 GIL，单线程性能下降太多，放弃。
- Python 3.13 提供可选的无 GIL 版本（`python3.13t`），3.14 进入官方支持阶段。默认发行版仍带 GIL：单线程会慢一些，很多 C 扩展还要改造。
- Go 和 Java 没有 GIL，线程或 goroutine 可以真正在多核上并行，共享数据同样要加锁。

## 五、asyncio

### 1. 厨师照看几口锅

asyncio 的模型是**一个厨师（一个线程）同时负责好几道菜（好几个协程）**：

- 煮面等水开时，定个闹钟先去切菜，闹钟响了再回来。这是 `await asyncio.sleep(...)` 或 `await` 一个网络请求。
- 站在锅前发呆，什么都不干。这是 `time.sleep(...)`、`requests.get(...)` 这类阻塞调用，厨师只有一个，他发呆时所有菜都停了。
- 安排「现在做哪道菜」的任务表，是事件循环。

**厨师只在 `await` 的地方主动换去做别的菜。** 没有 `await`，他就一直做手上这道。

### 2. 基本名词

| 名词 | 是什么 | 例子 |
| --- | --- | --- |
| 协程函数 | `async def` 定义的函数 | `async def ticker(): ...` |
| 协程对象 | 调用协程函数得到的东西，**函数体一行都还没执行** | `c = ticker()` |
| `await` | 执行这个对象，等它完成，拿到结果；如果它还没完成，就在这里暂停，让出控制权 | `await asyncio.sleep(1)` |
| Task | 交给事件循环调度的协程，可以和其他 Task 并发 | `asyncio.create_task(c)` |
| Future | 「将来会有的结果」，完成时把结果存进去，并通知等它的 Task | `asyncio.sleep` 内部会创建一个 |
| 事件循环 | 调度器 | `asyncio.run(main())` 会创建并启动它 |

协程函数内部**不一定**要有 `await`：没有 `await` 的 `async def` 合法，被执行时直接跑完，从不让出。

让协程对象运行起来的方式：

| 写法 | 效果 | 在哪里能用 |
| --- | --- | --- |
| `await c` | 执行 c，等它完成，拿到返回值 | 只能在 `async def` 里 |
| `asyncio.create_task(c)` | 交给事件循环在后台执行，当前代码不等它 | 事件循环运行时 |
| `asyncio.gather(c1, c2)` | 多个协程并发执行，返回一个可等待对象 | 同上 |
| `asyncio.run(c)` | 创建事件循环，执行 c 直到完成 | 普通函数里，通常是程序入口，只调用一次 |

普通函数里不能写 `await`，所以 async 代码往往从入口到底层全是 `async def`。FastAPI 和 Temporal Worker 都替你做好了入口的 `asyncio.run`。

### 3. 阻塞调用卡住事件循环

```python
import asyncio
import time

START = 0.0


def log(msg: str) -> None:
    print(f"{time.perf_counter() - START:4.1f}s  {msg}")


async def ticker() -> None:
    for i in range(4):
        log(f"tick {i}")
        await asyncio.sleep(0.5)


async def job_blocking() -> None:
    log("blocking 开始")
    time.sleep(2)                         # 阻塞调用，事件循环被卡住
    log("blocking 结束")


async def job_async() -> None:
    log("async 开始")
    await asyncio.sleep(2)                # 让出控制权
    log("async 结束")


async def main(job) -> None:
    await asyncio.gather(ticker(), job())


def run(job) -> None:
    global START
    START = time.perf_counter()
    asyncio.run(main(job))
    log("全部完成")


run(job_blocking)
print("-" * 30)
run(job_async)
```

```text
 0.0s  tick 0
 0.0s  blocking 开始
 2.0s  blocking 结束
 2.0s  tick 1
 2.5s  tick 2
 3.0s  tick 3
 3.5s  全部完成
------------------------------
 0.0s  tick 0
 0.0s  async 开始
 0.5s  tick 1
 1.0s  tick 2
 1.5s  tick 3
 2.0s  async 结束
 2.0s  全部完成
```

第一次运行的过程：

| 时间 | 事件循环在做什么 |
| --- | --- |
| 0.0 | `gather` 把两个协程包装成 Task，按参数顺序排进就绪队列，`main` 在 `await gather` 处暂停 |
| 0.0 | `ticker` 打印 `tick 0`，遇到 `await asyncio.sleep(0.5)`，定 0.5 秒闹钟后让出 |
| 0.0 | `job_blocking` 打印「开始」，遇到 `time.sleep(2)`：不是 `await`，控制权不交回，整个线程睡 2 秒 |
| 0.5 | `ticker` 的闹钟到点，但事件循环被卡着，没人处理 |
| 2.0 | `job_blocking` 结束，控制权回到事件循环，发现闹钟早过点了，叫醒 `ticker` |
| 2.0 ~ 3.5 | `ticker` 按节奏跑完，`gather` 返回 |

只有一个协程时，`await` 不会让它自己变快，该等还是要等。但实际程序里几乎总有别的协程：FastAPI 用一个事件循环处理成百上千个请求，在一个请求里写 `time.sleep(2)`，同进程的所有请求都卡 2 秒。**用 `await asyncio.sleep` 不是为了自己，而是为了不拖累别人。**

### 4. 事件循环每一轮做什么

事件循环手里有三样东西：

- **就绪队列**：现在就可以运行的任务，先进先出；
- **计时器堆**：按到期时间排序的闹钟。「堆」是能随时快速取出最早到期者的数据结构，所以排序依据是到期时间，不是登记顺序；
- **I/O 监听**：Linux 上是 `epoll`，和 Nginx 同一个机制。

每一轮：

1. 看有没有网络数据到达，把对应任务放进就绪队列；
2. 看有没有到期的闹钟，把回调放进就绪队列，**排在已有任务后面**；
3. 把这一轮开始时就绪队列里的任务依次各执行一步，每个跑到下一个 `await` 让出或跑完为止。

队列空了，事件循环就在 `epoll` 上睡眠，最多睡到最近的闹钟到期，不会空转。

**一个任务执行到 `await` 让出后，就离开了就绪队列**，挂在它等待的 Future 上，直到 Future 完成才被放回来。

例：A 睡 2 秒、B 睡 1 秒、C 忙 1 秒（中间不让出）、D 立即结束，用 `gather(A, B, C, D)` 启动。

| 时间 | 就绪队列 | 计时器堆 | 发生了什么 |
| --- | --- | --- | --- |
| 0s，第 1 轮 | A、B、C、D | 空 | |
| 0s | B、C、D | A@2s | A 定 2 秒闹钟后让出，离开队列 |
| 0s | C、D | B@1s、A@2s | B 定 1 秒闹钟后让出 |
| 0s → 1s | D | B@1s、A@2s | C 忙 1 秒后结束，期间 B 的闹钟到点但没人处理 |
| 1s | 空 | B@1s、A@2s | D 结束，第 1 轮结束 |
| 1s，第 2 轮 | B 的闹钟回调 | A@2s | 回调把结果写进 B 等的 Future，Future 把 B 放进队列 |
| 1s，第 3 轮 | B | A@2s | B 从 `await` 处继续，执行完毕 |
| 1s → 2s | 空 | A@2s | 在 `epoll` 上睡到 2 秒 |
| 2s | A | 空 | A 的闹钟到期，同样经 Future 放回队列，A 继续 |

这是当前 asyncio 实现的行为，不是文档承诺，业务代码不要依赖这种顺序，需要先后顺序时用 `await` 或锁明确表达。

### 5. 结果存在哪，怎么知道已经结束

靠 Future，类比餐厅的震动取餐器：

- **下单：** `asyncio.sleep(1)` 创建一个 Future，并定一个 1 秒后触发的闹钟。
- **拿着取餐器等：** `await` 发现 Future 没完成，把「完成时叫醒我」登记到 Future 上，然后让出。这时 Task 不在就绪队列里，事件循环不会反复问它好了没有。
- **取餐器响：** 闹钟到期，回调执行 `future.set_result(None)`，结果存进 Future，Future 按登记把 Task 放回就绪队列。
- **回来取餐：** Task 从 `await` 那一行继续，`await` 表达式的值就是 Future 里的结果。

暂停时的局部变量和执行位置保存在协程对象里，恢复时都还在。等网络数据也是同样的机制，只是写入 Future 结果的是 `epoll` 的通知。

`await` 是「可能」让出控制权的地方：沿调用链往下，最底层是一个未完成的 Future 时才会真的让出，一层层交回事件循环；最底层已经就绪，`await` 就和普通函数调用一样。明确让出一次的惯用写法是 `await asyncio.sleep(0)`。

### 6. 看代码时容易看错的四点

**一、连续的 `await` 是顺序执行。**

```python
await a()
await b()                        # a 完全结束后才开始 b

await asyncio.gather(a(), b())   # a 和 b 并发
```

Temporal 里 `await execute_activity(A)` 后接 `await execute_activity(B)`，表示 A 完成后才调度 B。

**二、`await` 一个协程不一定暂停。** 它内部没有真正需要等待的东西时，就像普通函数调用一样直接跑完。

**三、忘写 `await`，函数根本不执行。**

```python
async def main() -> None:
    save()      # 只创建了协程对象
                # RuntimeWarning: coroutine 'save' was never awaited
```

**四、两次 `await` 之间的代码不会被其他协程打断。**

```python
async def deduct(amount: int) -> None:
    global balance
    if balance >= amount:        # 两行之间没有 await，协程之间安全
        balance -= amount
```

在判断和扣减之间加一行 `await save_log()`，别的协程就可能插进来，这时才需要 `asyncio.Lock`。

### 7. 在 asyncio 里调用阻塞函数

```python
result = await asyncio.to_thread(subprocess.run, ["./upgrade.sh"])   # 放到线程池执行，不卡事件循环
```

## 六、线程和协程的关键区别

| | 线程 | 协程（asyncio） |
| --- | --- | --- |
| 一个任务执行 `while True: pass` | 每 5 毫秒被要求交出 GIL，其他线程照样轮流执行 | 永远不让出，所有协程卡死 |
| 一个任务执行 `time.sleep(2)` | 释放 GIL，其他线程不受影响 | 整个事件循环卡住 2 秒 |
| 切换由谁决定 | 操作系统抢占，加上 GIL 的 5 毫秒轮换 | 只在 `await` 处，完全靠任务自觉 |

所以写 asyncio 代码要特别小心阻塞调用，写多线程代码反而不太需要担心这一点。

## 七、线程池

预先创建固定数量的线程，任务排队，线程空了就领下一个。类比银行柜台：柜台数量固定，客户排队叫号。省掉反复创建线程的开销，同时限制并发量。

```python
import time
from concurrent.futures import ThreadPoolExecutor


def check_host(host: str) -> str:
    time.sleep(1)                     # 模拟一次阻塞的 SSH 调用
    return f"{host} ok"


with ThreadPoolExecutor(max_workers=4) as pool:
    results = list(pool.map(check_host, [f"host-{i}" for i in range(8)]))
# 8 个任务、4 个线程，约 2 秒
```

## 八、怎么选

| 任务类型 | 用什么 | 原因 |
| --- | --- | --- |
| 等网络、等磁盘，并发量大 | 协程 | 开销最小 |
| 要调用阻塞库：`subprocess.run`、paramiko、`requests` | 线程池 | 等 I/O 时释放 GIL |
| 纯 Python 大量计算 | 多进程 | 每个进程有自己的 GIL |

### Python 标准库

| 用途 | 标准库 | 常用的类和函数 |
| --- | --- | --- |
| 启动外部程序 | `subprocess` | `run`、`Popen` |
| 多进程跑 Python 代码 | `multiprocessing` | `Process`、`Pool`、`Queue`、`Lock` |
| | `concurrent.futures` | `ProcessPoolExecutor` |
| 多线程 | `threading` | `Thread`、`Lock`、`RLock`、`Event`、`Semaphore` |
| | `concurrent.futures` | `ThreadPoolExecutor` |
| | `queue` | `Queue`：线程安全的队列 |
| 协程 | `asyncio`，加上 `async`、`await` | `run`、`create_task`、`gather`、`TaskGroup`、`sleep`、`Lock`、`Queue`、`to_thread` |

```python
import asyncio
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor


def work(x: int) -> int:
    return x * x


async def work_async(x: int) -> int:
    await asyncio.sleep(0.1)
    return x * x


if __name__ == "__main__":
    with ProcessPoolExecutor(max_workers=4) as pool:     # 多进程：CPU 密集
        print(list(pool.map(work, range(8))))

    with ThreadPoolExecutor(max_workers=4) as pool:      # 多线程：阻塞 I/O
        print(list(pool.map(work, range(8))))

    async def main() -> None:                            # 协程：大量异步 I/O
        print(await asyncio.gather(*(work_async(i) for i in range(8))))

    asyncio.run(main())
```

### 对照 Go 和 Java

| | Python | Go | Java |
| --- | --- | --- | --- |
| 启动外部程序 | `subprocess` | `os/exec` | `ProcessBuilder` |
| 线程 | `threading.Thread` | 不直接暴露，由运行时管理 | `Thread` |
| 轻量并发单位 | 协程：`async def` | goroutine：`go f()` | 虚拟线程：`Thread.ofVirtual()` |
| 线程池 | `ThreadPoolExecutor` | 一般不需要 | `ExecutorService` |
| 互斥锁 | `threading.Lock`、`asyncio.Lock` | `sync.Mutex` | `synchronized`、`ReentrantLock` |

Go 的 goroutine 由运行时调度到多个系统线程上，可以抢占，一个 goroutine 阻塞时运行时把其他 goroutine 挪到别的线程，所以 Go 没有 `async`/`await`，写起来就是同步代码。Java 21 的虚拟线程思路相同。Python asyncio 是单线程、协作式的，必须显式 `await`。

## 九、待学习

- `asyncio.TaskGroup`、超时（`asyncio.timeout`）和取消
- `multiprocessing` 的进程间通信和启动方式（fork 与 spawn）
- 无 GIL 版本的实际表现
- 锁的细节，见锁那篇

## 十、在本项目中的使用

一个 Pod 里通常是这样的层次：

```text
Pod（容器）
└── 进程：例如 uvicorn 的一个 worker，或者 Temporal Worker
    ├── 主线程：运行事件循环
    │   └── 协程：每个 HTTP 请求、每个异步 Activity 各一个
    └── 线程池：执行同步的 Activity（调用阻塞库）
```

服务几乎都是 I/O 密集型，GIL 基本不会成为瓶颈；需要多核时开多个进程或多个 Pod。具体用法待补充。
