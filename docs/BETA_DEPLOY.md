# 受邀成员共享工作区的内测部署

在一台专用、可信的 Linux 主机运行 Docker Engine 28 或更新版本及 Docker Compose v2 或更新版本。所有受邀者均可查看、编辑和删除同一批策略。首次安装使用独立项目 quantblocks-beta 及新卷。Web 只发布到主机 127.0.0.1，数据库和 Redis 只在 Compose 网络中可达。成员用自己的 SSH 公钥进入。宿主机及可操作 Docker 的管理员也有访问权。

## 首次启动

上传发布包和同名 .sha256 文件，在主机执行以下命令。以下示例假定管理员有 Docker 权限。保持安装目录仅管理员可写。

```bash
sha256sum -c quantblocks-beta.tar.gz.sha256
mkdir -p /opt/quantblocks-beta
tar -xzf quantblocks-beta.tar.gz -C /opt/quantblocks-beta
cd /opt/quantblocks-beta
umask 077
# 此段仅在首次安装执行，升级时保留原密码。
( set -C
  { echo QB_RELEASE=beta-001
    echo POSTGRES_PASSWORD="$(openssl rand -hex 32)"
    echo QUANTBLOCKS_API_KEY="$(openssl rand -hex 32)"
  } > .env.beta
)
qb() { docker compose --env-file .env.beta -f compose.beta.yml "$@"; }
qb config -q
qb build web python-runner
qb up -d --no-build --wait --wait-timeout 360
qb ps -a
```

每次打开新终端后，进入安装目录，重新定义上述 qb 函数。构建需要访问系统软件源、npm、镜像仓库和 Prisma 引擎下载地址。容器启动顺序为数据库健康、Prisma 与行情表迁移成功、Web 与两个后台进程启动。migrate 退出码应为 0。查看错误用 `qb logs --tail=100 migrate web market-data paper-worker`。

如开放 AI Builder，在 .env.beta 增加 ANTHROPIC_API_KEY 并执行 `qb up -d --no-build web`。先设置供应商费用额度并实际生成一次草稿。单市场规则由 Python 计算交易信号。手写 Python 与自定义指标通过 Unix 套接字送到隔离的 python-runner，Web 和 paper-worker 均需挂载 python-socket。首次升级此版本时一起更新这些服务。

## 预热与验收

确认服务器所在地区可以合法使用选定交易所的公共 REST 与 WebSocket API。导入首批标的并核对返回行数、最新时间及数据质量。下例覆盖 BTC 小时线以及 BTC/ETH 双市场日线；其他标的和周期按测试范围补齐。

```bash
qb exec -T web npm run ingest -- --symbol 'BTC/USDT:USDT' --timeframe 1h --days 90
for symbol in 'BTC/USDT:USDT' 'ETH/USDT:USDT'; do
  qb exec -T web npm run ingest -- --symbol "$symbol" --timeframe 1d --days 365
done
qb exec -T web ./node_modules/.bin/prisma migrate status
qb exec -T market-data node --import tsx scripts/check-market-data.ts
qb exec -T redis redis-cli TTL paper-worker:heartbeat
qb exec -T postgres psql -U quantblocks -c 'SELECT exchange, connected, now()-heartbeat AS age FROM live_feeds'
qb exec -T postgres psql -U quantblocks -c 'SELECT exchange, now()-max(observed_at) AS newest_quote_age FROM live_quotes GROUP BY exchange'
curl -fsS http://127.0.0.1:3000/api/strategies >/dev/null
```

两家行情源应有新报价，Markets 页中的目标报价应在 30 秒内更新。采集进程心跳健康只证明进程在工作。模拟 worker 的 TTL 应为正。用测试策略执行真实数据回测，启动单市场后台加速回放，关闭页面后重开，确认期间游标前进且成交没有重复。跨市场模拟由页面轮询推进，单独验证启动、推进、停止和重置。

## 创建与撤销邀请

以下为 Debian/Ubuntu OpenSSH 示例。使用专用普通账户 qb-tunnel。在防火墙或云安全组仅放行受控 SSH 入口，保持 3000、5432、6379 对外关闭。生产数据库和 Redis 没有宿主机端口映射。

```bash
sudo adduser --disabled-password --gecos '' qb-tunnel
sudo install -d -o root -g root -m 755 /etc/ssh/authorized_keys
sudo touch /etc/ssh/authorized_keys/qb-tunnel
sudo chmod 644 /etc/ssh/authorized_keys/qb-tunnel
```

在 sshd 配置末尾加入以下段落，用 `sudo sshd -t` 校验后再 `sudo systemctl reload ssh`。保留现有管理员会话，另开终端验证。用 `sshd -T -C user=qb-tunnel,host=localhost,addr=127.0.0.1` 核对实际生效的配置（包括其他 Match 或 Include 规则）。

```text
Match User qb-tunnel
    AuthorizedKeysFile /etc/ssh/authorized_keys/%u
    AuthenticationMethods publickey
    PasswordAuthentication no
    KbdInteractiveAuthentication no
    AllowTcpForwarding local
    PermitOpen 127.0.0.1:3000
    AllowStreamLocalForwarding no
    AllowAgentForwarding no
    X11Forwarding no
    PermitTunnel no
    PermitTTY no
    PermitUserRC no
    MaxSessions 0
Match all
```

每位成员提交自己的公钥。管理员将每把公钥各写一行到 /etc/ssh/authorized_keys/qb-tunnel，格式为 `restrict,port-forwarding,permitopen="127.0.0.1:3000" ssh-ed25519 公钥内容 成员标识`。分发服务器 SSH 指纹给受邀成员核对。成员在自己电脑执行以下命令，并打开 http://127.0.0.1:3000 。

```bash
ssh -NT -o ExitOnForwardFailure=yes -L 127.0.0.1:3000:127.0.0.1:3000 qb-tunnel@服务器
```

发邀请前，用一把已登记的密钥验证可访问页面及 API，用未登记的密钥验证 SSH 登录失败，从服务器外确认三个业务端口均不可直接访问。撤销邀请时移除对应公钥；撤销已有连接还要在主机上终止该 SSH 会话。若难以辨认连接，可由管理员终止 qb-tunnel 的全部 SSH 连接，再由仍获邀成员重连。

## 升级与恢复

升级前暂停邀请访问并停止写入，再备份数据库、原发布包、镜像标签和 .env.beta。将备份复制到受控的异机存储。先用一次性新卷演练恢复。主机卷快照应在数据库干净停止时创建，恢复时使用相同的 PostgreSQL 与 TimescaleDB 镜像。

```bash
qb stop web market-data paper-worker
qb exec -T postgres pg_dump -U quantblocks -Fc quantblocks > quantblocks-before-upgrade.dump
test -s quantblocks-before-upgrade.dump
qb exec -T postgres pg_restore -l < quantblocks-before-upgrade.dump >/dev/null
```

将新包解压到新的发布目录，安全复制原 .env.beta，更新 QB_RELEASE 为唯一的新标签；继续使用同一个 Compose 项目名和数据卷。执行首次启动段的 build、up 和验收。若迁移兼容，停止新进程后回到旧发布目录，以原镜像标签执行 `qb up -d --no-build --wait`。若迁移不兼容，先在独立项目的新卷还原升级前快照；验证迁移、行情与策略后再切换入口。保留故障卷用于核对升级后的写入。含卷的 down -v 会删除数据，仅用于明确要销毁的一次性验证环境。
