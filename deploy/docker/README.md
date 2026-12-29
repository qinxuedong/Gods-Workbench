# 通用 NAS Docker 部署指南

本指南面向 **飞牛 fnOS / 群晖 Container Manager / 绿联 / 极空间 / Unraid / 1Panel** 及任意支持 Docker Compose V2 的 Linux NAS。

- **推荐路径（零门槛，无需 `git clone` 或本地构建）**：直接使用单文件 [`compose.nas.release.yml`](compose.nas.release.yml)，拉取官方预构建镜像 `ghcr.io/qinxuedong/gods-workbench`，挂载单个 `/data` 持久化卷，通过容器日志中的**一次性初始化引导码**在网页完成首次管理员创建。
- **开发/自定义源码构建与老用户三卷升级**：完整保留旧版 [`docker-compose.nas.yml`](docker-compose.nas.yml) 三卷布局，升级路径零破坏。

## 一、推荐：官方镜像单文件 Compose 快速部署

### 1. 准备单持久化目录与 `.env`

在 NAS 上创建一个空目录（示例：`<NAS持久化目录>`）并确保目录属主与你选定的非 root `GW_UID:GW_GID`（可在 NAS 终端执行 `id` 查看）一致：

```sh
mkdir -p "<NAS持久化目录>"
chown 1000:1000 "<NAS持久化目录>"  # 与 .env 中 GW_UID:GW_GID 保持一致
chmod 700 "<NAS持久化目录>"
```

下载 `compose.nas.release.yml` 与 `.env.example`（重命名为 `.env`）到同一目录，修改 `.env` 中的 3 个必填项：

- `GW_DATA_ROOT=<NAS持久化目录>`（容器自动在内部创建 `data/`、`auth/auth.sqlite3`、`video/`）
- `GW_ALLOWED_HOSTS=<浏览器访问的NAS_IP或域名>`
- `GW_UID` / `GW_GID`（与上面目录属主一致）

> **可选双层存储挂载**：如需接入公共素材库或独立项目工作区，可在 `compose.nas.release.yml` 中取消 `/media` 与 `/projects` 注释并填写宿主机绝对路径；启动后在工作台「设置 -> 目录权限」中添加 `/media` 即可。

### 2. 启动并获取一次性初始化引导码（免 SSH 建号）

```sh
docker compose -p gods-workbench --env-file .env -f compose.nas.release.yml up -d
docker compose -p gods-workbench --env-file .env -f compose.nas.release.yml logs --tail=80 app
```

当认证库为空（首次冷启动）时，容器控制台日志会输出一次带框线的引导码（默认约 30 分钟内有效、用后即废，绝不出现在未鉴权 API 中）：

```text
============================================================
  [首次初始化引导码]（仅显示一次，约 30 分钟内有效，用后即废）
  GWS-xxxxxxxxxxxxxxxxxxxxxxxx
  请在浏览器打开工作台，输入此引导码创建首位管理员。
  等价命令行（须先停止 app 服务释放数据锁）：docker compose ... run --rm --no-deps -it app python -m gw.core.local_accounts_cli setup-admin
============================================================
```

随后在局域网浏览器打开 `http://<NAS地址>:<GW_HOST_PORT>`，在「首次设置 · 创建管理员」弹窗中输入账号、密码与日志里的引导码即可完成建号并获取一次性恢复码。已有管理员后，再次重启容器不会再打印引导码，首次建号接口自动关闭（返回 `409`）。

> **等价命令行入口（须先停服释放数据锁）**：运行中的 `app` 容器持有数据目录跨进程排他锁，**请勿**在服务运行时直接 `docker compose exec`（会触发 `LOCK_HELD` 保护而失败）。如需改用 CLI 创建首位管理员，请先停止 `app` 服务，再通过一次性交互容器执行，完成后重新启动：
> ```sh
> docker compose -p gods-workbench --env-file .env -f compose.nas.release.yml stop app
> docker compose -p gods-workbench --env-file .env -f compose.nas.release.yml run --rm --no-deps -it app python -m gw.core.local_accounts_cli setup-admin
> docker compose -p gods-workbench --env-file .env -f compose.nas.release.yml up -d
> ```

## 二、`GW_ALLOWED_HOSTS` 避坑指引

服务默认开启主机头白名单校验，填写错误会导致页面返回 `Invalid host header`：

1. **只写主机名或 IP，不要带协议和端口**：
   - 正确：`GW_ALLOWED_HOSTS=192.0.2.10` 或 `GW_ALLOWED_HOSTS=nas.example.invalid,192.0.2.10`
   - 错误：`http://192.0.2.10:2077`、`192.0.2.10:2077`、`192.0.2.0/24`
2. **必须与浏览器地址栏完全一致**：通过反代域名访问时，须将域名加入 `GW_ALLOWED_HOSTS`（英文逗号分隔）。
3. 建议在路由器中为 NAS 绑定静态 DHCP，避免 IP 变动触发主机头拦截。

## 三、常见 NAS 面板复制即用要点

以下面板均无需克隆代码仓库，直接新建 Compose 项目并粘贴 `compose.nas.release.yml` 内容（将变量替换为面板环境变量或直接填入真实值）即可：

| NAS / 面板 | 关键操作步骤 | 查看引导码方式 |
|---|---|---|
| **飞牛 fnOS** | Docker -> Compose -> 新增项目 -> 粘贴 `compose.nas.release.yml` 并在「环境变量」填入 `GW_DATA_ROOT`、`GW_ALLOWED_HOSTS`、`GW_UID`/`GW_GID` | 容器列表 -> `gods-workbench` -> 日志 |
| **群晖 Container Manager** | 项目 -> 新增 -> 设置路径 -> 来源选「创建 docker-compose.yml」粘贴内容；确保共享文件夹已赋予对应 UID/GID 读写权限 | 容器 -> `gods-workbench` -> 日志 |
| **绿联 UGOS Pro** | Docker -> 项目 -> 创建 -> 填入 Compose 与 `.env`；宿主机路径选择「共享文件夹绝对路径」 | 容器 -> 详情 -> 日志 |
| **Unraid** | 安装 Compose Manager 插件新建 Stack，或手动 Add Container：镜像 `ghcr.io/qinxuedong/gods-workbench:latest`，路径 `/data`、端口 `2077`、变量 `GW_RUNTIME_MODE=prod`、`GW_PROD_ROOT=/data`、`GW_AUTH_MODE=local_account`、`GW_TRUSTED_LOCAL=0`、`GW_ALLOWED_HOSTS=<NAS_IP>` | Docker 页点击容器图标 -> Logs |
| **1Panel** | 容器 -> 编排 -> 创建编排 -> 粘贴 `compose.nas.release.yml` 并配置环境变量，目录权限设为 `1000:1000` | 容器 -> `gods-workbench` -> 日志 |

## 四、GHCR 拉取慢时的离线 `.tar.gz` 导入

若 NAS 所在网络访问 `ghcr.io` 较慢，可从 GitHub Releases 下载对应架构（`amd64` / `arm64`）的离线镜像归档包，上传到 NAS 后导入：

```sh
docker load -i gods-workbench-<version>-linux-amd64.tar.gz
```

导入后确认镜像标签与 `.env` 中的 `GW_IMAGE_TAG` 一致，再执行 `docker compose ... up -d --no-build` 即可直接启动。

## 五、升级与回滚

升级前请先备份 `GW_DATA_ROOT`（或利用 NAS 文件系统快照）：

```sh
# 1. 拉取目标版本（建议在 .env 中固定 GW_IMAGE_TAG=vX.Y.Z）
docker compose -p gods-workbench --env-file .env -f compose.nas.release.yml pull
# 2. 重建容器（切勿使用 down -v）
docker compose -p gods-workbench --env-file .env -f compose.nas.release.yml up -d --force-recreate
# 3. 核验健康状态
docker compose -p gods-workbench --env-file .env -f compose.nas.release.yml ps
```

**回滚**：将 `.env` 中的 `GW_IMAGE_TAG` 改回旧版本号并执行 `up -d --force-recreate`；仅在明确需要恢复旧数据时再从备份还原 `GW_DATA_ROOT`。

## 六、开发/源码构建与旧三卷兼容（`docker-compose.nas.yml`）

已按旧版三卷（`GW_DATA_DIR` / `GW_AUTH_DIR` / `GW_VIDEO_DIR`）部署的老用户无需迁移，可继续在仓库根目录执行：

```sh
cp deploy/docker/.env.example deploy/docker/.env
docker compose -p gods-workbench --env-file deploy/docker/.env -f deploy/docker/docker-compose.nas.yml config --quiet
docker compose -p gods-workbench --env-file deploy/docker/.env -f deploy/docker/docker-compose.nas.yml up -d --build
```

已有三卷数据目录的属主、权限与升级命令保持不变；也可在备份后将原 `data/`、`auth/`、`video/` 三个目录并入同一父目录作为新 `GW_DATA_ROOT` 平滑切换至单文件 `compose.nas.release.yml`。

## 七、可选：部署 System1 决策适配器

System1 是独立的可选 HTTP 适配器，不替代主应用，也不是启动主应用的前置条件。容器内监听 2077，宿主默认映射到 2078；完整配置与排错见 [System1 与 Kev 多规格部署指南](SYSTEM1.md)：

```sh
cp deploy/docker/.env.system1.example deploy/docker/.env.system1
docker compose -p gods-workbench-system1 --env-file deploy/docker/.env.system1 -f deploy/docker/docker-compose.system1.yml up -d --build
```
