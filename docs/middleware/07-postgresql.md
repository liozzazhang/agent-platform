# 07 PostgreSQL

[返回目录](README.md)

> 以 PostgreSQL 为主，对照 MySQL 8（InnoDB 引擎）。第三节的示例都可以在本地容器里运行，SQL 注释里写的是预期输出，具体数字可能不同。

## 一、为什么新项目多选 PostgreSQL

简单说：MySQL 当年胜在简单、读得快、复制好搭；PostgreSQL 一直功能更全、更严谨，但早年慢、难运维。这些年 PostgreSQL 补上了短板，功能上的优势还在，再加上扩展生态，新项目越来越多地选它。MySQL 没有被淘汰，存量巨大，在国内互联网仍是主流。

### MySQL 是怎么成为主流的

2000 年代网站开发的标准组合是 LAMP（Linux、Apache、MySQL、PHP），虚拟主机默认就送 MySQL。它当时的优势：

- 安装简单，默认配置就能用；
- 读多写少的网页场景下很快；
- 主从复制早就成熟，读写分离好搭；
- Facebook、阿里、腾讯大规模使用，运维经验和工具多。

同一时期的 PostgreSQL 性能偏慢，需要调优，还要理解 vacuum（清理旧版本数据）这类概念，内置的流复制到 2010 年才有。

### PostgreSQL 后来为什么追上来

| 原因 | 说明 |
| --- | --- |
| 功能更全 | 窗口函数、递归查询、`CHECK` 约束、`JSONB` 索引、部分索引、事务内 DDL，见第三节 |
| 更严谨 | 不合法的数据直接报错，没有「宽松模式」 |
| 扩展生态 | `pgvector` 向量检索、`PostGIS` 地理信息、`TimescaleDB` 时序、`Citus` 分片，一个库能顶好几个组件 |
| 社区治理 | 不属于任何一家公司，许可证宽松。MySQL 2010 年随 Sun 归入 Oracle，社区因此分叉出 MariaDB |
| 云厂商押注 | 各家云都有托管 PostgreSQL；Aurora、AlloyDB、Neon、Supabase 等新产品直接兼容它。Stack Overflow 开发者调查从 2023 年起 PostgreSQL 使用率超过 MySQL |

## 二、实验环境

```bash
# PostgreSQL
docker run -d --name pg-lab -e POSTGRES_PASSWORD=lab -p 5432:5432 postgres:16
docker exec -it pg-lab psql -U postgres

# MySQL（进入后先执行 CREATE DATABASE lab; USE lab;）
docker run -d --name mysql-lab -e MYSQL_ROOT_PASSWORD=lab -p 3306:3306 mysql:8.4
docker exec -it mysql-lab mysql -uroot -plab

# 做完清理
docker rm -f pg-lab mysql-lab
```

需要两个会话的实验，开两个终端各执行一次 `docker exec -it ...` 即可。

## 三、逐项对比

### 1. 不合法的数据：报错还是截断

PostgreSQL：

```sql
CREATE TABLE t_strict (name varchar(5));
INSERT INTO t_strict VALUES ('abcdefg');
-- ERROR:  value too long for type character varying(5)
```

MySQL 8 默认开启严格模式，行为相同：

```sql
CREATE TABLE t_strict (name varchar(5));
INSERT INTO t_strict VALUES ('abcdefg');
-- ERROR 1406 (22001): Data too long for column 'name' at row 1
```

但 MySQL 的行为取决于 `sql_mode`，老系统或者 DBA 改过配置时，可能是宽松模式：

```sql
SET SESSION sql_mode = '';
INSERT INTO t_strict VALUES ('abcdefg');
-- Query OK, 1 row affected, 1 warning
SHOW WARNINGS;
-- Warning | 1265 | Data truncated for column 'name' at row 1
SELECT * FROM t_strict;
-- abcde
```

数据被悄悄截断，只留下一个警告。宽松模式下，`2026-02-30` 这样的非法日期也会被存成 `0000-00-00`。PostgreSQL 没有这个开关，不合法就报错。

### 2. CHECK 约束

```sql
CREATE TABLE quota (
    team      text PRIMARY KEY,
    remaining numeric(12, 2) NOT NULL CHECK (remaining >= 0)
);
INSERT INTO quota VALUES ('team-dns', 100);
UPDATE quota SET remaining = remaining - 150 WHERE team = 'team-dns';
-- ERROR:  new row for relation "quota" violates check constraint "quota_remaining_check"
-- DETAIL:  Failing row contains (team-dns, -50.00).
```

MySQL 8.0.16 起也会检查（列类型改成 `varchar(64)` 和 `decimal(12, 2)`）：

```sql
-- ERROR 3819 (HY000): Check constraint 'quota_chk_1' is violated.
```

**注意：** 8.0.16 之前的 MySQL 能接受 `CHECK` 语法，但完全不检查。老版本上写了约束，不等于有约束。

### 3. 事务内的 DDL：迁移失败能不能完整回滚

一次数据库迁移通常有好几步。中间某一步出错时，前面已经执行的步骤能否撤销？

PostgreSQL：

```sql
BEGIN;
CREATE TABLE agents (id bigint PRIMARY KEY);
ALTER TABLE agents ADD COLUMN name text NOT NULL;
ALTER TABLE agents ADD COLUMN owner_id bigint REFERENCES users (id);   -- users 表不存在
-- ERROR:  relation "users" does not exist
ROLLBACK;

\d agents
-- Did not find any relation named "agents".
```

三步全部撤销，数据库回到迁移前的样子。

MySQL：

```sql
START TRANSACTION;
CREATE TABLE agents (id bigint PRIMARY KEY);          -- 执行 DDL 时隐式提交
ALTER TABLE agents ADD COLUMN name varchar(100) NOT NULL;
ALTER TABLE agents ADD COLUMN owner_id bigint, ADD FOREIGN KEY (owner_id) REFERENCES users (id);
-- ERROR 1824 (HY000): Failed to open the referenced table 'users'
ROLLBACK;

SHOW CREATE TABLE agents;
-- 表还在，name 列也在
```

MySQL 8 的「原子 DDL」只保证单条 DDL 要么全做、要么不做，不能把多条 DDL 放进一个事务。迁移失败时数据库停在中间状态，要手工清理后才能重跑。

Alembic 在 PostgreSQL 上默认把迁移放在事务里执行，迁移失败会自动完整回滚。

### 4. JSONB 和 GIN 索引

```sql
CREATE TABLE usage_events (
    id    bigserial PRIMARY KEY,
    attrs jsonb NOT NULL
);

INSERT INTO usage_events (attrs)
SELECT jsonb_build_object(
    'team',   'team-' || (i % 100),
    'model',  CASE WHEN i % 2 = 0 THEN 'gpt-mini' ELSE 'qwen-plus' END,
    'tokens', i % 5000)
FROM generate_series(1, 200000) AS i;

EXPLAIN ANALYZE SELECT count(*) FROM usage_events WHERE attrs @> '{"team": "team-7"}';
-- Seq Scan on usage_events ...          没有索引，全表扫描

CREATE INDEX ON usage_events USING gin (attrs jsonb_path_ops);
ANALYZE usage_events;

EXPLAIN ANALYZE SELECT count(*) FROM usage_events WHERE attrs @> '{"team": "team-7"}';
-- Aggregate
--   ->  Bitmap Heap Scan on usage_events
--         Recheck Cond: (attrs @> '{"team": "team-7"}'::jsonb)
--         ->  Bitmap Index Scan on usage_events_attrs_idx
```

`@>` 表示「包含」。一个 GIN 索引覆盖所有键：换成查 `{"model": "qwen-plus"}` 或者 `{"team": "team-7", "model": "gpt-mini"}`，用的都是同一个索引。

MySQL 的 JSON 列不能直接建索引，要为每个要查询的路径单独建一个函数索引：

```sql
ALTER TABLE usage_events
    ADD INDEX idx_team ((CAST(attrs ->> '$.team' AS CHAR(32)) COLLATE utf8mb4_bin));

SELECT count(*) FROM usage_events WHERE attrs ->> '$.team' = 'team-7';
```

这里有个坑：如果不写 `COLLATE utf8mb4_bin`，索引的排序规则和 `->>` 的返回值对不上，查询时用不到这个索引。

### 5. 部分索引

部分索引是只给满足条件的行建索引。

**场景一：只关心少数行。** 预留记录里绝大多数已经结算，定时任务只需要扫描「待处理且已过期」的那一小部分：

```sql
CREATE TABLE reservations (
    id         bigserial PRIMARY KEY,
    team       text NOT NULL,
    status     text NOT NULL,
    expires_at timestamptz NOT NULL
);
CREATE INDEX reservations_pending_idx ON reservations (expires_at) WHERE status = 'pending';

SELECT id FROM reservations WHERE status = 'pending' AND expires_at < now();
```

索引只包含 `pending` 的行，体积小，已结算的行变多也不会让它变大。

**场景二：在数据库层面保证「同时只能有一个」。** 下面的表只是示例，不代表本项目的设计。同一个 agent 可以有很多条已结束的记录，但运行中的最多一条：

```sql
CREATE TABLE runs (
    id       bigserial PRIMARY KEY,
    agent_id text NOT NULL,
    status   text NOT NULL
);
CREATE UNIQUE INDEX runs_one_running_per_agent ON runs (agent_id) WHERE status = 'running';

INSERT INTO runs (agent_id, status) VALUES ('a1', 'running');
INSERT INTO runs (agent_id, status) VALUES ('a1', 'done'), ('a1', 'done');   -- 成功
INSERT INTO runs (agent_id, status) VALUES ('a1', 'running');
-- ERROR:  duplicate key value violates unique constraint "runs_one_running_per_agent"
-- DETAIL:  Key (agent_id)=(a1) already exists.
```

这和 Temporal Workflow ID 的「同一 ID 同时只有一个运行中的执行」是同一种思路，只是由数据库来保证。

MySQL 没有部分索引，要借助生成列绕一下。这利用了唯一索引允许多个 `NULL` 的特点：

```sql
CREATE TABLE runs (
    id            bigint AUTO_INCREMENT PRIMARY KEY,
    agent_id      varchar(64) NOT NULL,
    status        varchar(16) NOT NULL,
    running_agent varchar(64) AS (IF(status = 'running', agent_id, NULL)) STORED,
    UNIQUE KEY one_running_per_agent (running_agent)
);
```

### 6. 更新一行时发生了什么（MVCC）

两种数据库都用多版本（MVCC）让读写互不阻塞，但旧版本放的位置不同：

| | PostgreSQL | MySQL（InnoDB） |
| --- | --- | --- |
| `UPDATE` 怎么做 | 写一份完整的新版本行，旧版本留在表里，标记为「已失效」 | 原地修改，旧版本写进单独的回滚日志（undo log） |
| 旧版本怎么清理 | vacuum 回收，默认由 autovacuum 自动执行 | purge 线程清理回滚日志 |
| 代价 | 频繁更新时表和索引会膨胀，需要关注 autovacuum | 长事务会让回滚日志堆积 |

在 PostgreSQL 里可以直接看到新版本：

```sql
CREATE TABLE mvcc_demo (id int PRIMARY KEY, v int);
INSERT INTO mvcc_demo VALUES (1, 0);

SELECT ctid, xmin, * FROM mvcc_demo;
--  ctid  | xmin | id | v
-- (0,1)  |  750 |  1 | 0

UPDATE mvcc_demo SET v = 1 WHERE id = 1;

SELECT ctid, xmin, * FROM mvcc_demo;
--  ctid  | xmin | id | v
-- (0,2)  |  751 |  1 | 1
```

- `ctid` 是行的物理位置，`(0,2)` 表示第 0 页第 2 个位置。更新后位置变了，说明这是一行新写入的数据。
- `xmin` 是写入这个版本的事务号。

再看失效的旧版本，统计信息是异步更新的，可能要等一两秒：

```sql
SELECT n_live_tup, n_dead_tup, n_tup_hot_upd FROM pg_stat_user_tables WHERE relname = 'mvcc_demo';
-- n_live_tup | n_dead_tup | n_tup_hot_upd
--          1 |          1 |             1

VACUUM mvcc_demo;
-- 再查一次，n_dead_tup 变回 0
```

`n_tup_hot_upd` 是 HOT 更新的次数。被更新的列（这里是 `v`）不在任何索引里，而且新版本能放在同一页时，PostgreSQL 不用更新索引，代价小很多。反过来，频繁更新带索引的列，写入放大最明显。Uber 2016 年从 PostgreSQL 迁到 MySQL，这是主要原因之一。

### 7. 条件更新：原子扣减

本项目的配额扣减就是这种写法。检查和扣减在一条语句里完成：

```sql
UPDATE quota SET remaining = 50 WHERE team = 'team-dns';

UPDATE quota SET remaining = remaining - 30
WHERE team = 'team-dns' AND remaining >= 30
RETURNING remaining;
-- 返回 20；余额不够时返回 0 行，表示扣减失败
```

**两个会话并发验证：**

| 步骤 | 会话 A | 会话 B |
| --- | --- | --- |
| 1 | `UPDATE quota SET remaining = 50 WHERE team = 'team-dns';` | |
| 2 | `BEGIN;` 然后执行上面的扣减语句，返回 20，先不提交 | |
| 3 | | 执行同一条扣减语句，卡住不返回，因为这一行被 A 锁着 |
| 4 | `COMMIT;` | |
| 5 | | 立刻返回 0 行，`UPDATE 0` |

第 5 步的关键：B 等到 A 提交后，会基于最新的值（20）**重新判断** `remaining >= 30`，判断不成立，于是不扣。所以不会超扣。

MySQL 的 `UPDATE` 也读取最新的已提交版本，结果相同。区别在于 MySQL 没有 `RETURNING`，要看影响行数，再另外 `SELECT` 一次余额。

**用 Python 跑一个并发版本：**

`quota_demo.py`，运行方式是 `uv run --with asyncpg quota_demo.py`：

```python
import asyncio

import asyncpg

DSN = "postgresql://postgres:lab@localhost:5432/postgres"


async def deduct_atomic(pool: asyncpg.Pool, amount: int) -> bool:
    row = await pool.fetchrow(
        "UPDATE quota SET remaining = remaining - $1 "
        "WHERE team = 'team-dns' AND remaining >= $1 RETURNING remaining",
        amount,
    )
    return row is not None


async def deduct_check_then_update(pool: asyncpg.Pool, amount: int) -> bool:
    async with pool.acquire() as conn:
        remaining = await conn.fetchval("SELECT remaining FROM quota WHERE team = 'team-dns'")
        if remaining < amount:
            return False
        await asyncio.sleep(0.05)   # 放大「查」和「改」之间的窗口
        await conn.execute(
            "UPDATE quota SET remaining = remaining - $1 WHERE team = 'team-dns'", amount)
        return True


async def run(pool: asyncpg.Pool, deduct) -> None:
    await pool.execute(
        "INSERT INTO quota VALUES ('team-dns', 100) "
        "ON CONFLICT (team) DO UPDATE SET remaining = 100")
    results = await asyncio.gather(*(deduct(pool, 30) for _ in range(10)), return_exceptions=True)
    ok = sum(r is True for r in results)
    errors = sum(isinstance(r, Exception) for r in results)
    remaining = await pool.fetchval("SELECT remaining FROM quota WHERE team = 'team-dns'")
    print(f"{deduct.__name__}: 成功 {ok} 次，报错 {errors} 次，剩余 {remaining}")


async def main() -> None:
    pool = await asyncpg.create_pool(DSN, min_size=10, max_size=10)
    await run(pool, deduct_atomic)
    await run(pool, deduct_check_then_update)
    await pool.close()


asyncio.run(main())
```

预期输出：

```text
deduct_atomic: 成功 3 次，报错 0 次，剩余 10.00
deduct_check_then_update: 成功 3 次，报错 7 次，剩余 10.00
```

- **原子写法：** 10 个请求并发，只有 3 个扣成功，其余 7 个返回 0 行，属于正常的「余额不足」。
- **先查后改：** 10 个请求查询时看到的都是 100，全部通过检查。第 4 个开始扣成负数时，被 `CHECK (remaining >= 0)` 拦下来，所以报错 7 次。

把表上的 `CHECK` 约束去掉再跑（`ALTER TABLE quota DROP CONSTRAINT quota_remaining_check;`），先查后改的结果会变成「成功 10 次，剩余 -200.00」。

这说明两件事：

1. 并发扣减要用条件更新，不能先查后改；
2. `CHECK` 约束是最后一道防线，应用代码写错了，数据库也不会存下非法数据。

### 8. 其他常用差异

| 能力 | PostgreSQL | MySQL 8 |
| --- | --- | --- |
| 默认隔离级别 | 读已提交（READ COMMITTED） | 可重复读（REPEATABLE READ） |
| 写入后返回结果 | `RETURNING` | 没有，要再查一次 |
| 冲突时更新 | `INSERT ... ON CONFLICT (列) DO UPDATE` | `INSERT ... ON DUPLICATE KEY UPDATE` |
| 跳过被锁的行 | `FOR UPDATE SKIP LOCKED` | 8.0 起支持 |
| 窗口函数、递归查询 | 支持 | 8.0 起支持 |
| 数组、范围类型 | 原生支持 | 没有 |
| 库内消息通知 | `LISTEN` / `NOTIFY` | 没有 |
| 命名空间 | 一个库下可以有多个 schema，一个事务可以跨 schema | schema 就是 database |

隔离级别和各种锁的细节，放到锁那篇再讲。

## 四、MySQL 仍然更合适的情况

- **频繁更新带索引的列：** 见第三节第 6 点，InnoDB 原地更新，写入放大更小。
- **团队已有成熟的 MySQL 运维体系：** 高可用切换、备份恢复、Vitess 分片都已经搭好。
- **要用兼容 MySQL 的分布式数据库：** 比如 TiDB、OceanBase，继续用 MySQL 体系，迁移成本最低。

## 五、还有哪些关系型数据库

| 类别 | 代表 | 说明 |
| --- | --- | --- |
| 商业数据库 | Oracle、SQL Server、IBM Db2 | 银行、电信、传统企业多用，功能强，授权费贵 |
| 开源单机 | PostgreSQL、MySQL、MariaDB | MariaDB 是 MySQL 的分支，部分 Linux 发行版用它替代 MySQL |
| 嵌入式 | SQLite | 不是服务，就是一个文件，嵌在程序里用；Temporal 本地开发服务端也用它 |
| 分布式数据库 | TiDB、OceanBase（兼容 MySQL）；CockroachDB、YugabyteDB（兼容 PostgreSQL）；Google Spanner | 数据自动分片到多台机器，单机放不下时使用 |
| 云厂商自研 | AWS Aurora、阿里 PolarDB、Google AlloyDB | 存储和计算分离，对外兼容 MySQL 或 PostgreSQL |
| 国产数据库 | 达梦、人大金仓、openGauss、GaussDB | 信创场景使用；人大金仓、openGauss 源自 PostgreSQL |

新数据库很少自己发明协议，多数兼容 MySQL 或 PostgreSQL。会用 PostgreSQL，换到兼容它的数据库上成本也低。

## 六、待学习

- 索引原理：B-tree、GIN、BRIN 各适合什么；怎么读 `EXPLAIN ANALYZE`
- autovacuum 的工作方式和调优
- 隔离级别、行锁、咨询锁，见锁那篇
- 连接池：应用侧连接池和 PgBouncer
- 复制与高可用：流复制、Patroni
- 备份与恢复：`pg_dump`、基于 WAL 的时间点恢复
- 表分区

## 七、在本项目中的使用

选型时考虑的几点：

- 配额扣减、用量计费是账本类数据，看重严格校验和 `CHECK` 约束；
- 数据库迁移用 Alembic，事务内 DDL 能保证迁移失败时完整回滚；
- 受理记录和 outbox 要在同一个事务里提交，按领域拆的几个 schema 在同一个库里，一个事务就能覆盖；
- Temporal 的存储也支持 PostgreSQL，整个系统只需运维一种数据库。

具体版本和各个表的设计待补充。
