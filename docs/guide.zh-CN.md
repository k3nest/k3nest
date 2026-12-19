# 使用指南

[English](guide.md) | 简体中文 · [返回 README](../README.zh-CN.md)

- [节点](#节点)
- [局域网 IP](#局域网-ip)
- [外部节点](#外部节点)
- [连接已有集群](#连接已有集群)
- [登录、用户与权限](#登录用户与权限)
- [HTTPS 与反向代理](#https-与反向代理)
- [使用已有的 LDAP 服务器](#使用已有的-ldap-服务器)
- [kubectl 等工具](#kubectl-等工具)
- [AI 工具](#ai-工具)
- [Helm](#helm)

## 节点

新集群没有节点，节点及其角色均由管理员添加和指定：可以是本机的虚拟机、其他位置的机器（见[外部节点](#外部节点)），或两者兼有。第一个控制平面节点负责创建集群。

以下操作均可在“节点”页面完成。虚拟机也可以通过 `k3nest` 命令管理。本文中的 `k3nest` 命令均在容器内执行，在主机上须加上前缀 `docker exec k3nest`：

```bash
docker exec k3nest k3nest node add --count 2 --memory 4096    # 仅检查主机资源是否足够，不执行。默认为工作节点，
                                                              # 控制平面节点使用 --role server
docker exec k3nest k3nest node add --count 2 --memory 4096 --yes
docker exec k3nest k3nest node remove node2                   # 显示哪些内容会迁移、需要等待或将丢失
docker exec k3nest k3nest node remove node2 --yes --lose localVolumes
docker exec k3nest k3nest node rebuild node2 --yes            # 以相同名称重建，使用新磁盘
docker exec k3nest k3nest node start node2                    # 启动已停止的虚拟机
docker exec k3nest k3nest operations                          # 正在执行和已执行的操作
docker exec k3nest k3nest operation <id> cancel               # 或 continue、force、retry、restore
```

- 不带 `--yes` 时，命令只显示计划。会丢失的内容须用 `--lose` 逐项指明。
- 移除或重建节点前会先驱逐其中的容器组，规则与 `kubectl drain` 相同。受 PodDisruptionBudget 限制时会等待，5 分钟后由管理员决定如何处理。
- 在删除磁盘之前，或控制平面节点退出 etcd 之前，操作都可以撤回。容器在操作过程中停止时，下次启动后由管理员决定是否继续；只有已经开始的删除会自动完成。
- 集群中还有其他节点时，不能移除唯一的控制平面节点。请先添加另一个控制平面节点，或将某个工作节点改为控制平面节点，控制平面随之迁移。数据库始终为 etcd，只有一个控制平面节点时也是如此。
- 界面使用 Kubernetes 的名称：控制平面节点即 k3s 的 server，工作节点即 agent。
- “节点”页面按角色排列节点。拖动节点更改角色，以及添加、调整资源和移除，都先列为待应用的更改，查看影响后再统一执行。各项更改依次执行，先添加新节点；某一项未成功时，其余更改等待管理员决定。
- 更改角色不会更换节点，其中的容器继续运行。调整虚拟机资源时会关机再启动，磁盘只能增大。只有两个控制平面节点时，其中一个关机期间 Kubernetes 无法响应。
- 超过半数的控制平面节点永久丢失后，Kubernetes 将无法响应。此时可在“节点”页面打开剩余控制平面节点的菜单，选择“以该节点恢复集群…”：集群使用该节点的数据继续运行，其他控制平面节点关机并脱离集群，之后可重建或移除。仅当其他控制平面节点确实无法恢复时才应执行此操作。
- `local-path` 存储类的存储卷位于某个节点的磁盘上，节点移除后随之删除。请先在存储卷声明中点击“迁移”，将数据迁移到其他节点；复制并校验完成之前，使用该存储卷的工作负载会停止运行。由 Operator 管理的数据库（例如 CloudNativePG）会自行复制数据，无需迁移。
- 安装失败或中断的节点（包括因 `docker stop` 中断的节点）会标记为异常并保持原状，其他节点的安装继续进行。原因可通过 `k3nest node list` 查看，该节点可重建或移除。没有完成安装的控制平面节点仍会随其他节点一起开机，因为它可能已是 etcd 的成员，缺少它时 etcd 可能无法达到多数。
- 节点信息保存在 `/storage/cluster/nodes.json`。新节点的默认规格由[环境变量](../README.zh-CN.md#环境变量)指定。已移除节点的编号不会再次使用。
- 如需从头开始，请停止容器并删除 `/storage/nodes` 和 `/storage/cluster`：`docker run --rm -v k3nest:/storage --entrypoint rm ghcr.io/k3nest/k3nest:latest -rf /storage/nodes /storage/cluster`。

## 局域网 IP

每台虚拟机都可以在容器所在的局域网中使用独立的 IP 地址，在添加虚拟机时填写，或在节点页面中设置。局域网中的其他设备（例如浏览器，或向各节点分发请求的代理）可通过该地址访问节点上的应用。

- 运行 K3Nest 的主机自身无法访问这些地址，这是 macvlan 的限制，其他设备不受影响。
- 节点的所有端口都可以访问，包括 `NodePort` 和 `LoadBalancer` 类型的 Service 使用的端口。以下端口除外：22、2379 至 2381、6443、10248 至 10260，以及 8472/udp。应用能看到访问者的真实地址。
- 地址与节点信息一起保存。容器位于该地址所属的网络时，地址才会生效。

## 外部节点

局域网或云上的机器可以作为控制平面节点或工作节点加入集群，集群也可以完全由外部机器组成。外部机器之间，以及外部机器与虚拟机之间，通过 Tailscale 网络连接。该网络由自建的 headscale（Tailscale 控制服务器的开源实现）管理，不使用 Tailscale 官方的服务和中继。

1. 在界面的“节点 → 外部节点网络”中，由 K3Nest 在一台独立的主机上安装 headscale：填写其公网 IP 地址，以及可使用 sudo 的用户（或 root）。该主机须为 Ubuntu 22.04 及以上版本或 Debian 12 及以上版本，使用 systemd，并开放 TCP 443 和 UDP 3478 端口；不需要域名和 Docker，也不会从互联网下载内容。headscale 使用自带的中继和自签名证书，K3Nest 添加的每台机器都会信任该证书。该主机不是集群节点，安装完成后 K3Nest 不再对其进行操作。

   也可以连接已有的 headscale：填写地址和 API 密钥（通过 `headscale apikeys create` 创建），使用自签名证书时还需提供根证书；或导入另一个 K3Nest 导出的文件。测试连接不会更改任何内容。保存后，容器以 `k3nest-router`（名称已占用时自动使用其他名称）加入该网络，通告虚拟机的内部网段和容器组网段，并使用该密钥批准这些路由。多个集群可以共用一个 headscale，但网段不能重复；尚无节点的集群在加入时会自动选用空闲网段。
2. 在“节点 → 添加节点 → 外部机器”中，填写 SSH 地址、可使用 sudo 的用户（或 root）以及密码或私钥。继续之前，请将显示的主机密钥与该机器上 `ssh-keygen -lf` 的输出进行核对。随后 K3Nest 检查该机器，不做任何更改：系统须为 Ubuntu 22.04 及以上版本或 Debian 12 及以上版本，使用 systemd 和 cgroup v2，架构为 x86_64 或 arm64，并且未安装 Kubernetes、k3s 或 Tailscale。
3. K3Nest 在该机器上创建账号 `k3nest`，使用单独的密钥并授予 sudo 权限，不保存填写的密码。然后从容器复制 k3s 和 Tailscale（该机器无需下载任何内容），加入网络，按所选角色安装 k3s（工作节点使用单独的加入令牌），批准其容器组网段，并测试两侧的容器组能否互相访问。

集群管理员对外部机器拥有完全控制权。移除外部节点时，会驱逐其中的容器组，并在集群和网络中注销该节点，不会对机器本身做任何更改：k3s、Tailscale 和账号仍保留在机器上，清除后才能再次添加。

外部节点连接容器的 UDP 41641 端口。未开放该端口时，多数情况下也能直接连接；双方都位于严格的 NAT 之后时，开放该端口有助于直接连接。

## 连接已有集群

尚无节点的 K3Nest 可以连接已有的集群：在界面中选择“连接已有集群”，填入管理员的 kubeconfig，其中须直接包含证书或令牌。之后可以像管理 K3Nest 创建的集群一样管理其中的 Kubernetes 资源，节点仅显示状态。K3Nest 会在该集群中创建一个服务账号和若干集群角色。一个容器管理一个集群：管理其他集群时请启动新的容器，不再管理时删除容器即可。

## 登录、用户与权限

- 新安装的 K3Nest 有一个账号 `admin`，密码为 `k3nest`。该密码是公开的，因此修改之前无法进行任何操作。请在启动后尽快登录，在此之前局域网中的任何人都可以登录。
- `k3nest admin link` 生成一次性链接，15 分钟内有效，可用于重置管理员密码，或应急登录1 小时。
- 管理员在“用户与权限”页面为用户分配角色。只读用户可查看除 Secret 内容以外的所有资源。操作员还可以启动节点，并修改指定命名空间中的资源，包括其中的 Secret。管理员可执行任何操作。权限保存在 `/storage/ui`，并由 Kubernetes 执行；每个指定的命名空间中会创建名为 `k3nest:operators` 的 RoleBinding。
- 将命名空间分配给非管理员时，如该命名空间没有设置容器组安全限制，会自动设为“基线”（Kubernetes Pod 安全性标准中的 `baseline` 级别），禁止创建特权容器组和挂载节点目录的容器组。这类容器组可取得节点的 root 权限，进而控制整个集群。分配权限的窗口会列出不符合该限制的容器组，以及该命名空间中具有集群范围权限的服务账号；可修改该命名空间的用户能够使用这些服务账号的权限。该限制可在命名空间菜单的“容器组安全限制”中更改。
- 对节点执行的操作和所做的决定都会记入审计日志，包括操作人。移除节点，或重建正常运行的节点时，须再次输入密码。
- 内置账号保存在 `/storage/ui/accounts.ldif`，审计日志保存在 `/storage/audit`，保留12 个月。账号文件或权限文件损坏、丢失时，可执行 `k3nest admin restore-accounts` 使用副本恢复，副本与最近一次更改一致。
- 左上角、浏览器标签页和登录页上的名称与标志可在“设置”页面更改。
- kubeconfig 以及 `/storage/cluster` 中的其他文件可用于完全控制集群，请妥善保管。

## HTTPS 与反向代理

- 使用 HTTP 时，密码和页面内容在网络中以明文传输，仅适合在本机或可信任的网络中使用。其他情况请使用 HTTPS：在 K3Nest 前设置反向代理（见 `UI_TRUSTED_PROXIES`），或设置 `UI_TLS`，此时管理界面使用 443 端口。
- 使用 `UI_TLS=self` 时，浏览器不信任 K3Nest 的 CA，会显示警告。请将证书指纹与 `k3nest admin link` 输出的指纹进行核对，或在设备上安装 `https://<地址>/ca.crt`。在 iPhone 上，须安装并信任该证书，才能使用实时数据。该 CA 仅对 `UI_HOSTNAMES` 中的名称和私有地址有效。之后新增主机名时会生成新的 CA，需要重新安装；新增私有地址则不需要。
- 一次性链接使用容器的局域网地址，或 `UI_HOSTNAMES` 中的第一个名称。以其他端口号发布时，请在 `UI_PUBLIC_PORT` 中指定：`-p 127.0.0.1:8000:80 -e UI_PUBLIC_PORT=8000`。
- 使用主机名访问时，建议为管理界面使用单独的主机名，因为浏览器会将同一主机的 Cookie 发送到其所有端口。仅凭 Cookie 无法登录。
- `UI_TRUSTED_PROXIES` 指定可信任的反向代理，K3Nest 将采信其提供的访问者地址和协议。发布了管理界面的端口时，不要填写 Docker 网络的网关，也不要填写包含该网关的整个网段：经发布端口进入的请求可能带有该网关的地址，任何人都可以借此伪造来源地址。请为代理使用单独的网络和固定地址，仅填写该地址，并且不要发布端口。
- 节点及其中的容器组无法访问容器内的管理界面。将端口发布到主机后，K3Nest 会阻止通过 Docker 网关和 `UI_HOSTNAMES` 中的地址进行的访问；通过其他途径访问时，与局域网中的其他设备一样需要登录。

## 使用已有的 LDAP 服务器

各环境变量见 [README](../README.zh-CN.md#外部-ldap-服务器)。设置 `LDAP_URL` 后，使用该服务器（例如 OpenLDAP 或 Active Directory）中的账号，不再使用内置账号，两者不能同时使用。K3Nest 只读取账号和验证密码。创建、停用账号和设置密码须在该服务器上进行；账号在 K3Nest 中的权限仍在“用户与权限”页面分配，未分配角色的账号无法登录。在服务器上删除或停用账号后，已有的会话会在5 分钟内结束；修改密码不会结束会话。

设置 `LDAP_ADMIN_FILTER` 后，由 LDAP 服务器决定哪些账号是管理员。符合该筛选条件的账号无需在 K3Nest 中分配角色，其角色也无法在 K3Nest 中更改。账号不再符合条件后，将失去管理员角色，已有的会话会在 5 分钟内结束；此前在 K3Nest 中为该账号分配的角色不会恢复，需要重新分配。

未设置 `LDAP_ADMIN_FILTER` 时，初始状态下所有账号都没有角色：请执行 `k3nest admin link`，通过链接应急登录，并在“用户与权限”页面指定管理员。LDAP 服务器无法访问时不能登录，但已有的会话继续有效，一次性链接也仍可使用。使用 `ldap://` 且未设置 `LDAP_START_TLS` 时，密码在网络中以明文传输。

使用 Active Directory 时，`LDAP_BIND_DN` 也可以是 `name@example.com` 的形式；设置 `LDAP_USER_ATTRIBUTE=userPrincipalName` 后，用户可以该形式的名称登录。Active Directory 通常不接受未加密的密码验证，请使用 `ldaps://` 或 `LDAP_START_TLS=1`。

## kubectl 等工具

管理员可在“连接凭据”页面为 `kubectl`、Lens、k9s 或构建服务器生成 kubeconfig。权限可选管理员、查看整个集群、编辑或查看指定命名空间；有效期从 1 天到 1 年，或直至吊销。kubeconfig 只显示一次，K3Nest 不保存。每份凭据可单独吊销，立即生效。

这些工具直接连接 API Server。控制平面节点为外部机器时，直接连接该机器的 6443 端口，K3Nest 停止后仍可使用；为虚拟机时，经由容器的 6443 端口连接。以其他端口号发布时，请设置 `API_PUBLIC_PORT`。

## AI 工具

K3Nest 提供 MCP 服务，Claude Code、Cursor、Trae 等 AI 工具可连接管理界面端口上的 `/mcp`。管理员在“连接凭据”页面为某个账号创建令牌，AI 工具以该账号的身份查看和修改资源，权限不超过该账号的当前权限。超出权限的操作会被 K3Nest 或 Kubernetes 拒绝，所做的更改以该账号记入审计日志。建议使用专用账号，仅授予所需的角色和命名空间。

AI 工具可以查看集群中的问题及其原因，读取和修改 Kubernetes 资源，查看日志，在容器中执行命令，查看节点、操作记录和最近数小时的资源用量，以及启动节点、迁移存储卷，并处理状态为“等待确认”的操作。读取 Secret 时不显示其内容。添加或移除节点、管理用户等操作只能在界面中执行。

```json
{"mcpServers": {"k3nest": {"type": "http", "url": "http://<地址>/mcp", "headers": {"Authorization": "Bearer <令牌>"}}}}
```

没有令牌时无法访问。AI 工具读取的内容会发送至其 AI 服务商。使用 HTTP 时，令牌可能被同一网络中的其他人截获，见 `UI_TLS`。

## Helm

已预置以下 Chart 仓库：cert-manager（`jetstack`）、Prometheus（`prometheus-community`）、Grafana（`grafana-community`）、CloudNativePG（`cnpg`）、Valkey（`valkey`）、metrics-server（`metrics-server`），以及存储相关的 NFS 和 SMB 驱动（`csi-driver-nfs`、`csi-driver-smb`）、`longhorn` 和 `piraeus`。“扩展组件”页面可安装其中的部分组件，并预先填好适合当前集群的参数。仓库在首次启动时写入，随后读取索引；当时无法访问互联网的，在之后启动时读取。已删除的仓库不会重新添加。
