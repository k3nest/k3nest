# K3Nest

[English](README.md) | 简体中文

**用一个容器运行和管理完整的 Kubernetes 集群。**

K3Nest 在一个 Docker 容器中运行完整的 [k3s](https://k3s.io)（轻量级 Kubernetes 发行版）集群。集群的节点是容器内的 QEMU/KVM 虚拟机，各有独立的内核；局域网和云上的其他机器也可以作为节点加入。从添加节点到部署应用，均可在内置的网页管理界面中完成。

![命名空间概要（示例数据）](docs/images/overview.zh-CN.png)

## 功能特性

- **节点管理**：添加、移除、重建虚拟机，调整其资源和角色，排空节点，通过 SSH 将已有机器加入集群。执行前会说明每项更改的影响。
- **工作负载**：通过表单或 YAML 创建和编辑工作负载，调整镜像版本和副本数，回滚，查看日志，打开终端。出现异常时显示具体原因。
- **网络与存储**：管理应用路由（Ingress）、网关路由（Gateway API）、证书、存储类、存储卷和快照，并可安装 Traefik 和常用存储驱动。
- **Helm**：管理 Chart 仓库，安装、升级、回滚和卸载应用。
- **用户与权限**：使用内置账号，或外部 LDAP 服务器（包括 Active Directory）中的账号；按角色和命名空间分配权限，操作记入审计日志。
- **接入其他工具**：为 `kubectl`、Lens 等工具生成 kubeconfig；AI 工具可通过 MCP 接入，权限不超过指定的账号。
- **管理已有集群**：没有节点的 K3Nest 可连接已有的 Kubernetes 集群，使用相同的界面管理。一个 K3Nest 管理一个集群。

管理界面支持中文和英文，适配电脑、平板和手机。

## 适用场景

- 在家用服务器、NAS 等以容器方式运行应用的主机上，搭建真正的多节点集群。
- 运行 Longhorn 等依赖节点内核功能的组件，或演练节点故障、排空和扩缩容。
- 将家中、办公室和云上的机器组成一个集群，统一管理机器和应用。

所有控制平面节点都位于同一台主机时，该主机停机会导致集群不可用。需要高可用时，请将至少三个控制平面节点分布在不同的主机上。

## 环境要求

| 项目 | 要求 |
|---|---|
| 主机 | Linux，x86_64 或 arm64，已安装 Docker，支持 KVM（存在 `/dev/kvm` 设备） |
| 内存 | 默认规格（2 GiB）的节点每个约占 2.3 GiB，另需为主机和 K3Nest 保留 0.5 GiB |
| 磁盘 | K3Nest 镜像约占 1.7 GB，首次创建集群时另需下载约 0.9 GB。每个节点至少需要 5 GiB 可用空间，默认最多增长到 20 GiB。应用镜像的缓存最多占用 20 GiB（可调整）。建议使用 SSD。 |
| 网络 | 有线网卡，以及局域网中未被占用的 IP 地址：K3Nest 使用一个，需要从局域网访问的节点各使用一个 |

## 快速开始

### 1. 创建局域网网络

K3Nest 在局域网中使用独立的 IP 地址，为此须创建 macvlan 网络。先查看主机的网卡、网关和网段，第二条命令中的 `eth0` 须替换为第一条命令显示的网卡：

```bash
ip route | grep default    # default via 192.168.1.1 dev eth0：网关为 192.168.1.1，网卡为 eth0
ip -4 addr show eth0       # inet 192.168.1.10/24：网段为 192.168.1.0/24
```

然后创建 macvlan 网络。请将网段、网关和网卡替换为实际的值：

```bash
docker network create -d macvlan \
  --subnet 192.168.1.0/24 --gateway 192.168.1.1 \
  -o parent=eth0 k3nest-lan
```

主机上已有同一网段的 macvlan 网络时，直接使用该网络，无需重复创建。

### 2. 启动 K3Nest

为 K3Nest 选择一个未被占用的地址，并避开路由器自动分配（DHCP）的范围。下面以 `192.168.1.50` 为例：

```bash
docker run -d --name k3nest --restart unless-stopped \
  --network k3nest-lan --ip 192.168.1.50 \
  --device /dev/kvm --device /dev/vhost-net --device /dev/net/tun \
  --cap-add NET_ADMIN --stop-timeout 180 \
  -v k3nest:/storage \
  ghcr.io/k3nest/k3nest:latest
```

- `--stop-timeout 180` 为节点留出关机时间。Docker 默认只等待 10 秒，超时后节点会被强制断电。
- 提示找不到 `/dev/vhost-net` 或 `/dev/net/tun` 时，执行 `sudo modprobe vhost_net` 或 `sudo modprobe tun`，再执行 `docker start k3nest`。
- 主机不支持 KVM 时，去掉 `--device /dev/kvm` 和 `--device /dev/vhost-net`。节点将以软件模拟方式运行，速度明显降低，每个节点的内存占用增加约 1 GiB。
- 数据也可以保存在主机目录中：将 `k3nest:/storage` 改为 `<目录的绝对路径>:/storage`，后续命令中的 `k3nest:/storage` 也须相应替换。目录须位于本地磁盘，不能使用网络共享。

### 3. 登录

在局域网中的另一台设备上打开 `http://192.168.1.50`，以用户名 `admin`、密码 `k3nest` 登录，并按提示设置新密码（至少 15 个字符）。初始密码是公开的，请在启动后尽快完成此步骤。

受 macvlan 限制，运行 K3Nest 的主机自身无法访问该地址。页面无法打开时，可执行 `docker logs k3nest` 查看原因。

### 4. 创建集群

创建首个集群时，K3Nest 会下载 Ubuntu 和 k3s。从 GitHub 下载较慢时，请在创建前将“设置”中的“k3s 下载源”改为“国内镜像站”。

1. 打开“节点 → 集群结构”，点击“添加节点”。节点类型选择“虚拟机”，角色选择“控制平面节点”，局域网 IP 填写一个未被占用的地址（例如 `192.168.1.51`），然后点击“加入待应用的更改”。需要更多节点时重复此步骤，角色选择“工作节点”。
2. 点击“查看并创建”，确认内容后点击“创建”。进度显示在“操作记录”中，节点状态变为“就绪”后即可部署应用。

### 5. 访问应用

1. 打开“网络 → 入口类”，点击“安装 Traefik”。
2. 在命名空间的“概要”页面点击“创建工作负载”，填写镜像等信息，并在“服务与路由”中依次添加 Service 和 HTTP 路由。
3. 在 DNS 服务器或电脑的 `hosts` 文件中，将路由使用的域名解析到任一节点的局域网 IP，然后通过浏览器访问该域名。路由未填写域名时，直接访问 `http://192.168.1.51`。

### 仅在本机试用

没有可用的局域网 IP 时，可将端口发布到主机，在主机上通过 `http://localhost` 访问管理界面：

```bash
docker run -d --name k3nest \
  -p 127.0.0.1:80:80 -p 127.0.0.1:6443:6443 \
  --device /dev/kvm --device /dev/vhost-net --device /dev/net/tun \
  --cap-add NET_ADMIN --stop-timeout 180 \
  -v k3nest:/storage \
  ghcr.io/k3nest/k3nest:latest
```

采用此方式时，节点没有局域网 IP，集群中的应用可通过 `kubectl port-forward` 访问，所需的 kubeconfig 在“连接凭据”页面生成。80 端口已被占用时，将 `-p 127.0.0.1:80:80` 改为 `-p 127.0.0.1:8000:80 -e UI_PUBLIC_PORT=8000`，并访问 `http://localhost:8000`。

## 日常维护

```bash
docker stop k3nest                        # 关闭所有节点后停止，最多需要 3 分钟
docker start k3nest
docker logs -f k3nest                     # K3Nest 和节点的日志
docker exec k3nest k3nest node list       # 查看节点状态
docker exec k3nest k3nest admin link      # 管理员忘记密码时，生成一次性登录链接
```

请勿对运行中的 K3Nest 使用 `docker kill` 或 `docker rm -f`，否则所有节点会被强制断电，可能损坏数据。

### 更新

拉取新镜像，删除旧容器，再以原来的参数重新执行 `docker run`。数据保存在 Docker 卷中，不受影响；集群的 k3s 版本也不会改变。

```bash
docker pull ghcr.io/k3nest/k3nest:latest
docker stop k3nest && docker rm k3nest
# 再以原来的参数执行 docker run
```

`latest` 始终指向最新版本。需要固定版本时，将其替换为具体的版本标签。

### 备份与恢复

节点磁盘、账号和设置都保存在名为 `k3nest` 的 Docker 卷中。备份前请先停止 K3Nest：

```bash
docker stop k3nest
docker run --rm --entrypoint tar -v k3nest:/storage:ro -v "$PWD":/backup \
  ghcr.io/k3nest/k3nest:latest -C /storage -czSf /backup/k3nest.tar.gz .
docker start k3nest
```

恢复时，先将备份解压到新的 Docker 卷：

```bash
docker run --rm --entrypoint tar -v k3nest-restored:/storage -v "$PWD":/backup:ro \
  ghcr.io/k3nest/k3nest:latest -C /storage -xzSf /backup/k3nest.tar.gz
```

再将 `docker run` 命令中的 `k3nest:/storage` 改为 `k3nest-restored:/storage`，启动 K3Nest。

备份文件包含集群的密钥，请妥善保管。

## 环境变量

通过 `-e 名称=值` 设置，均为可选。更改后需要重新创建容器，数据不受影响。以下示例启用 HTTPS，并将新节点的默认规格改为 4 核、8 GiB，其中的 `…` 表示快速开始中的其余参数：

```bash
docker run -d --name k3nest … \
  -e UI_TLS=self -e UI_HOSTNAMES=k3nest.example.com \
  -e NODE_CPUS=4 -e NODE_MEM=8192 \
  ghcr.io/k3nest/k3nest:latest
```

### 管理界面

| 变量 | 默认值 | 说明 |
|---|---|---|
| `UI_TLS` | `off` | `off`：使用 HTTP。`self`：使用 HTTPS，证书由 K3Nest 签发。`files`：使用 HTTPS 和自有证书。 |
| `UI_TLS_CERT_FILE`、`UI_TLS_KEY_FILE` | | 证书和私钥在容器中的路径，文件须挂载到容器。`UI_TLS=files` 时必填，文件更新后自动重新加载。 |
| `UI_HOSTNAMES` | | 访问管理界面使用的域名和地址，以逗号分隔 |
| `UI_PORT` | `80`，启用 HTTPS 时为 `443` | 管理界面在容器中的端口 |
| `UI_PUBLIC_PORT` | 与 `UI_PORT` 相同 | 通过 `-p` 将管理界面发布到其他端口时，填写该主机端口 |
| `UI_TRUSTED_PROXIES` | | 可信任的反向代理的地址或网段，以逗号分隔 |
| `UI_SESSION_IDLE` | `1h` | 无操作时会话的有效时间，格式如 `30m`、`12h`，`0` 表示不限 |
| `UI_SESSION_MAX` | `12h` | 会话的最长有效时间 |
| `UI_SIGNIN_FAILURES` | `5` | 同一账号在 15 分钟内输错密码的次数上限，达到后暂时无法登录 |
| `UI_SIMPLE_PASSWORDS` | | 设为 `1` 时不检查密码强度，仅用于测试环境 |

### 节点与 k3s

| 变量 | 默认值 | 说明 |
|---|---|---|
| `NODE_CPUS` | `2` | 新节点默认的 CPU 核数 |
| `NODE_MEM` | `2048` | 新节点默认的内存，单位为 MiB |
| `NODE_DISK` | `20G` | 新节点默认的磁盘大小 |
| `GUEST_ARCH` | 与主机相同 | 虚拟机的架构：`x86_64` 或 `aarch64`。使用 KVM 时须与主机一致。 |
| `SHUTDOWN_TIMEOUT` | `150` | 停止容器时等待节点关机的秒数，应比 `--stop-timeout` 至少小 20 |
| `K3S_VERSION` | `v1.37.3+k3s1` | 新集群的 k3s 版本。之后添加的节点与集群版本一致。 |
| `K3S_DOWNLOAD_URL` | GitHub | k3s 的下载地址，文件位于 `<地址>/<版本>/<文件名>`。在“设置”中选择的下载源优先。 |
| `K3S_INSTALLER_URL` | k3s 源码仓库 | k3s 安装脚本 `install.sh` 的地址 |
| `BASE_IMAGE_URL` | Ubuntu 官方站点 | 虚拟机所用 Ubuntu 镜像的下载地址 |
| `BASE_IMAGE_SUMS_URL` | Ubuntu 官方站点 | 上述镜像的 SHA256 校验值列表的地址 |

### 网络

`NET_PREFIX`、`NET_DOMAIN`、`POD_CIDR` 和 `SERVICE_CIDR` 在创建集群后无法更改，各网段不得重叠。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `NET_PREFIX` | `10.89.0` | 容器内部网络的网段前缀，`10.89.0` 表示 `10.89.0.0/24` |
| `NET_DOMAIN` | `k3nest.internal` | 内部网络的域名 |
| `POD_CIDR` | `10.42.0.0/16` | 容器组网段 |
| `SERVICE_CIDR` | `10.43.0.0/16` | Service 网段 |
| `API_PORT` | `6443` | Kubernetes API 在容器中的端口 |
| `API_PUBLIC_PORT` | 与 `API_PORT` 相同 | 通过 `-p` 将 Kubernetes API 发布到其他端口时，填写该主机端口，用于生成 kubeconfig |

### 镜像缓存

节点通过 K3Nest 的缓存拉取镜像，同一镜像只需从互联网下载一次。

| 变量 | 默认值 | 说明 |
|---|---|---|
| `IMAGE_CACHE_SIZE` | `20` | 缓存的上限，单位为 GiB，`0` 表示停用缓存 |
| `IMAGE_CACHE_REGISTRIES` | `docker.io,registry.k8s.io,ghcr.io,quay.io` | 使用缓存的镜像仓库 |

### 外部 LDAP 服务器

设置 `LDAP_URL` 后，使用 OpenLDAP、Active Directory 等服务器中的账号登录，不再使用内置账号：

```bash
docker run -d --name k3nest … \
  -v /etc/k3nest/ldap-password:/run/secrets/ldap-password:ro \
  -e LDAP_URL=ldaps://ldap.example.com \
  -e LDAP_BASE_DN=ou=people,dc=example,dc=com \
  -e LDAP_BIND_DN=cn=k3nest,ou=services,dc=example,dc=com \
  -e LDAP_BIND_PASSWORD_FILE=/run/secrets/ldap-password \
  ghcr.io/k3nest/k3nest:latest
```

| 变量 | 默认值 | 说明 |
|---|---|---|
| `LDAP_URL` | | 服务器地址，以 `ldaps://` 或 `ldap://` 开头。多个地址以空格分隔，按顺序尝试。 |
| `LDAP_BASE_DN` | | 账号在目录中的位置（Base DN），设置 `LDAP_URL` 时必填 |
| `LDAP_BIND_DN` | | 用于查询目录的账号（Bind DN），只需读取权限，须同时设置密码。未设置时匿名查询。 |
| `LDAP_BIND_PASSWORD_FILE` | | 包含上述账号密码的文件在容器中的路径 |
| `LDAP_BIND_PASSWORD` | | 直接指定上述密码，与 `LDAP_BIND_PASSWORD_FILE` 二选一 |
| `LDAP_USER_ATTRIBUTE` | `sAMAccountName` 或 `uid` | 用作登录名的属性 |
| `LDAP_USER_FILTER` | `(objectClass=person)` | 可登录账号的筛选条件 |
| `LDAP_ADMIN_FILTER` | | 管理员账号的筛选条件，例如 `(memberOf=cn=admins,ou=groups,dc=example,dc=com)`。须同时符合 `LDAP_USER_FILTER`。 |
| `LDAP_START_TLS` | `0` | 设为 `1` 时，在 `ldap://` 连接上启用 TLS |
| `LDAP_CA_FILE` | 系统信任的 CA | 用于验证服务器证书的 CA 证书在容器中的路径，PEM 格式 |

符合 `LDAP_ADMIN_FILTER` 的账号以管理员身份登录，其他账号由管理员在“用户与权限”中分配角色，未分配角色的账号无法登录。未设置 `LDAP_ADMIN_FILTER` 时，所有账号初始均没有角色：请执行 `docker exec k3nest k3nest admin link`，打开生成的一次性链接，选择“应急登录”，并指定管理员。

## 使用 Docker Compose

也可以使用 Docker Compose 启动，参数与 `docker run` 相同。请先完成快速开始的第 1 步，再将以下内容保存为 `compose.yaml`，并执行 `docker compose up -d`：

```yaml
services:
  k3nest:
    image: ghcr.io/k3nest/k3nest:latest
    container_name: k3nest
    restart: unless-stopped
    networks:
      lan:
        ipv4_address: 192.168.1.50
    devices:
      - /dev/kvm
      - /dev/vhost-net
      - /dev/net/tun
    cap_add:
      - NET_ADMIN
    stop_grace_period: 180s
    volumes:
      - storage:/storage
    # environment:
    #   UI_TLS: self

networks:
  lan:
    external: true
    name: k3nest-lan

volumes:
  storage:
    name: k3nest
```

## 更多说明

[使用指南](docs/guide.zh-CN.md)介绍节点与角色、局域网 IP、外部节点、连接已有集群、用户与权限、HTTPS 与反向代理、LDAP，以及 kubectl 和 AI 工具的接入方式。

## 从源码构建

构建镜像只需要 Git 和 Docker：

```bash
git clone https://github.com/k3nest/k3nest.git
cd k3nest
docker build -t k3nest .
```

参与开发需要 Node.js 22.13 或更高版本、Python 3 和 C++ 编译器：

```bash
npm install
npm test                 # 构建并运行测试
npm run dev:sample       # 使用示例数据的管理界面：http://localhost:8080
npm run dev              # 连接到 http://localhost 上运行的 K3Nest，支持热更新
```

| 路径 | 内容 |
|---|---|
| `packages/app` | 容器的主进程，基于 [lakutata](https://github.com/lakutata/lakutata) |
| `packages/ui` | 管理界面，基于 Next.js |
| `packages/cli` | `k3nest` 命令 |
| `packages/shared` | 各部分共用的类型和规则 |

## 许可证

K3Nest 采用 [MIT 许可证](LICENSE)发布。镜像中包含的第三方软件（如 QEMU、Helm）适用各自的许可证，详见管理界面“设置”中的“第三方软件许可”。
