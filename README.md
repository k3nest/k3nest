# K3Nest

English | [简体中文](README.zh-CN.md)

**Run and manage a complete Kubernetes cluster from one container.**

K3Nest runs a multi-node cluster of [k3s](https://k3s.io), a lightweight Kubernetes distribution, inside a single Docker container. Each node is a
QEMU/KVM virtual machine with its own kernel, and other machines in your network or in the cloud can join as nodes too. You add nodes, deploy
applications and manage the whole cluster in the built-in web UI.

![The overview of a namespace, with sample data](docs/images/overview.en.png)

## Features

- **Nodes**: Add, remove, rebuild and resize virtual machines, change the role of a node, drain nodes, and join existing machines over SSH. K3Nest
  shows what a change will do before you confirm it.
- **Workloads**: Create and edit workloads with forms or YAML, change images and replicas, roll back, read logs and open terminals. When something
  fails, the UI says why.
- **Network and storage**: Manage Ingresses, Gateway API routes, certificates, storage classes, volumes and snapshots. Traefik and common storage
  drivers can be installed in the UI.
- **Helm**: Manage chart repositories, and install, upgrade, roll back and uninstall applications.
- **Users and permissions**: Use the built-in accounts, or an external LDAP server such as OpenLDAP or Active Directory. Permissions are assigned by
  role and namespace, and an audit log records who did what.
- **Other tools**: Create kubeconfigs for `kubectl`, Lens and others, and let AI tools connect over MCP (Model Context Protocol) with the permissions
  of an account you choose.
- **Existing clusters**: Connect K3Nest to a Kubernetes cluster that it did not create. Each K3Nest container manages one cluster.

The UI is available in English and Chinese, for desktops, tablets and phones.

## Use cases

- Run a real multi-node cluster on a home server, a NAS or any other host where applications run in containers.
- Run software that depends on kernel features of the node, such as Longhorn, or rehearse node failures, draining and scaling.
- Combine machines at home, in the office and in the cloud into one cluster, and manage the machines and their applications in one place.

If all control plane nodes run on one host, the cluster goes down with that host. For high availability, spread at least three control plane nodes
over different hosts.

## Requirements

| | |
|---|---|
| Host | Linux on x86_64 or arm64, with Docker and KVM (the device `/dev/kvm` exists) |
| Memory | About 2.3 GiB for each node of the default size (2 GiB), plus 0.5 GiB for the host and K3Nest |
| Disk | About 1.7 GB for the image, 0.9 GB of downloads for the first cluster, and up to 20 GiB for the image cache (adjustable). Each node needs at least 5 GiB of free space, and its disk can grow to 20 GiB by default. An SSD is recommended |
| Network | A wired network interface, and unused IP addresses in your local network: one for K3Nest, and one for each node that other devices should reach |

## Quick start

### 1. Create a network

K3Nest gets its own IP address in your local network, through a Docker macvlan network. Find the network interface, the gateway and the subnet of the
host. In the second command, replace `eth0` with the interface shown by the first one:

```bash
ip route | grep default    # default via 192.168.1.1 dev eth0: the gateway is 192.168.1.1, the interface eth0
ip -4 addr show eth0       # inet 192.168.1.10/24: the subnet is 192.168.1.0/24
```

Create the network. Replace the subnet, the gateway and `eth0` with your own values:

```bash
docker network create -d macvlan \
  --subnet 192.168.1.0/24 --gateway 192.168.1.1 \
  -o parent=eth0 k3nest-lan
```

If the host already has a macvlan network for this subnet, use that one instead.

### 2. Start K3Nest

Choose an unused address for K3Nest, outside the range your router assigns by DHCP, and use it in place of `192.168.1.50`:

```bash
docker run -d --name k3nest --restart unless-stopped \
  --network k3nest-lan --ip 192.168.1.50 \
  --device /dev/kvm --device /dev/vhost-net --device /dev/net/tun \
  --cap-add NET_ADMIN --stop-timeout 180 \
  -v k3nest:/storage \
  ghcr.io/k3nest/k3nest:latest
```

- `--stop-timeout 180` gives the nodes time to shut down. By default Docker waits only 10 seconds, and then cuts their power.
- If Docker reports that `/dev/vhost-net` or `/dev/net/tun` does not exist, run `sudo modprobe vhost_net` or `sudo modprobe tun` on the host, then
  `docker start k3nest`.
- On a host without KVM, leave out `--device /dev/kvm` and `--device /dev/vhost-net`. The nodes then run on software emulation, which is much slower
  and takes about 1 GiB more memory for each node.
- To keep the data in a directory on the host, replace `k3nest:/storage` with `/path/to/directory:/storage` in this and all later commands. The directory
  must be on a local disk, not on a network share.

### 3. Sign in

On another device in your local network, open `http://192.168.1.50`. The host that runs K3Nest cannot open this address itself, because of a limitation
of macvlan.

Sign in as `admin` with the password `k3nest`. You are then asked to set a new password of at least 15 characters. The first password is public, so do
this as soon as K3Nest is running.

If the page does not open on another device either, run `docker logs k3nest` to see why.

### 4. Create the cluster

For the first cluster, K3Nest downloads Ubuntu and k3s. If downloads from GitHub are slow where you are, first choose another source under
**Settings → Downloads of k3s**.

1. Open **Nodes → Structure** and press **Add node**. Select **Virtual machine** and the role **Control plane node**, enter an unused LAN IP such as
   `192.168.1.51`, and press **Add to the plan**. Repeat this for more nodes, with the role **Worker node**.
2. Press **Review and create**, check the summary, and press **Create**.

The **Activity** page shows the progress. The cluster can be used once its nodes are ready.

### 5. Open your applications

1. Open **Network → Ingress classes** and press **Install Traefik**.
2. Open the **Overview** of a namespace and create a workload. In the form, add a Service and an HTTP route under **Services and routes**.
3. Create a DNS record, or an entry in the `hosts` file of your computer, that points the host name of the route to the LAN IP of any node. Then open
   the host name in a browser. If the route has no host name, open `http://192.168.1.51`.

### Trying K3Nest without a LAN address

If you have no free address in your local network, publish the ports on the host instead, and open the UI on that host at `http://localhost`:

```bash
docker run -d --name k3nest \
  -p 127.0.0.1:80:80 -p 127.0.0.1:6443:6443 \
  --device /dev/kvm --device /dev/vhost-net --device /dev/net/tun \
  --cap-add NET_ADMIN --stop-timeout 180 \
  -v k3nest:/storage \
  ghcr.io/k3nest/k3nest:latest
```

The nodes then have no LAN IPs either. To reach an application in the cluster, create a kubeconfig on the **Credentials** page and use
`kubectl port-forward`. If port 80 is already in use, replace `-p 127.0.0.1:80:80` with `-p 127.0.0.1:8000:80 -e UI_PUBLIC_PORT=8000` and open
`http://localhost:8000`.

## Maintenance

```bash
docker stop k3nest                        # shuts all nodes down, then stops. Takes up to three minutes
docker start k3nest
docker logs -f k3nest                     # the log of K3Nest and the nodes
docker exec k3nest k3nest node list       # the state of the nodes
docker exec k3nest k3nest admin link      # a one-time link for an administrator who forgot the password
```

Never use `docker kill` or `docker rm -f` on a running K3Nest: it cuts the power of all nodes and may damage their data.

### Updating

Pull the new image, remove the old container, and start a new one with the same `docker run` command as before. The data stays in the volume, and the
k3s version of the cluster does not change.

```bash
docker pull ghcr.io/k3nest/k3nest:latest
docker stop k3nest && docker rm k3nest
# then run your docker run command again
```

`latest` always points to the newest version. To stay on one version, use its tag instead of `latest`.

### Backup and restore

The Docker volume `k3nest` holds everything: the disks of the nodes, the accounts and the settings. Stop K3Nest before you back it up:

```bash
docker stop k3nest
docker run --rm --entrypoint tar -v k3nest:/storage:ro -v "$PWD":/backup \
  ghcr.io/k3nest/k3nest:latest -C /storage -czSf /backup/k3nest.tar.gz .
docker start k3nest
```

To restore a backup, first unpack it into a new volume:

```bash
docker run --rm --entrypoint tar -v k3nest-restored:/storage -v "$PWD":/backup:ro \
  ghcr.io/k3nest/k3nest:latest -C /storage -xzSf /backup/k3nest.tar.gz
```

Then start K3Nest with `-v k3nest-restored:/storage` instead of `-v k3nest:/storage`.

A backup contains the keys of the cluster. Keep it safe.

## Environment variables

All environment variables are optional. Set them with `-e NAME=value`. To change one later, stop and remove the container, then run `docker run` again
with the new value: the data stays in the volume. In the examples, `…` stands for the other options from the quick start.

This example turns on HTTPS and gives new nodes 4 CPUs and 8 GiB of memory by default:

```bash
docker run -d --name k3nest … \
  -e UI_TLS=self -e UI_HOSTNAMES=k3nest.example.com \
  -e NODE_CPUS=4 -e NODE_MEM=8192 \
  ghcr.io/k3nest/k3nest:latest
```

### Web UI

| Variable | Default | Description |
|---|---|---|
| `UI_TLS` | `off` | Protocol of the UI. `off`: HTTP. `self`: HTTPS with a certificate issued by K3Nest. `files`: HTTPS with your own certificate |
| `UI_TLS_CERT_FILE`, `UI_TLS_KEY_FILE` | | Paths of the certificate and the private key in the container, for `UI_TLS=files`. Changed files are loaded automatically |
| `UI_HOSTNAMES` | | Host names and addresses at which you open the UI, separated by commas. Used for one-time links and for the certificate of `UI_TLS=self` |
| `UI_PORT` | `80`, with HTTPS `443` | Port of the UI in the container |
| `UI_PUBLIC_PORT` | Same as `UI_PORT` | Port of the host at which the UI is published with `-p`, if it is a different one |
| `UI_TRUSTED_PROXIES` | | Addresses or networks of trusted reverse proxies, separated by commas |
| `UI_SESSION_IDLE` | `1h` | Time without activity after which a session ends, such as `30m` or `12h`; `0` for no limit |
| `UI_SESSION_MAX` | `12h` | Maximum length of a session |
| `UI_SIGNIN_FAILURES` | `5` | Number of wrong passwords within 15 minutes after which an account cannot sign in for a while |
| `UI_SIMPLE_PASSWORDS` | | `1` allows short and simple passwords to be set. For test environments only |

### Nodes and k3s

| Variable | Default | Description |
|---|---|---|
| `NODE_CPUS` | `2` | Default number of CPUs of a new node |
| `NODE_MEM` | `2048` | Default memory of a new node, in MiB |
| `NODE_DISK` | `20G` | Default disk size of a new node |
| `GUEST_ARCH` | Same as the host | Architecture of the virtual machines: `x86_64` or `aarch64`. With KVM, it must be that of the host |
| `SHUTDOWN_TIMEOUT` | `150` | Time the nodes have to shut down when the container stops, in seconds. Keep it at least 20 seconds below `--stop-timeout` |
| `K3S_VERSION` | `v1.37.3+k3s1` | k3s version of a new cluster. Nodes added later get the version of the cluster |
| `K3S_DOWNLOAD_URL` | GitHub | Base URL for k3s downloads, which are expected at `<url>/<version>/<file>`. A source chosen under **Settings** takes precedence |
| `K3S_INSTALLER_URL` | The k3s source repository | URL of the k3s install script, `install.sh` |
| `BASE_IMAGE_URL` | The Ubuntu website | URL of the Ubuntu image for the virtual machines |
| `BASE_IMAGE_SUMS_URL` | The Ubuntu website | URL of the list of SHA256 checksums for that image |

### Network

`NET_PREFIX`, `NET_DOMAIN`, `POD_CIDR` and `SERVICE_CIDR` cannot be changed after the cluster has been created, and the ranges must not overlap.

| Variable | Default | Description |
|---|---|---|
| `NET_PREFIX` | `10.89.0` | Prefix of the internal network: `10.89.0` stands for `10.89.0.0/24` |
| `NET_DOMAIN` | `k3nest.internal` | Domain of the internal network |
| `POD_CIDR` | `10.42.0.0/16` | IP address range of the pods |
| `SERVICE_CIDR` | `10.43.0.0/16` | IP address range of the Services |
| `API_PORT` | `6443` | Port of the Kubernetes API in the container |
| `API_PUBLIC_PORT` | Same as `API_PORT` | Port of the host at which the Kubernetes API is published with `-p`, if it is a different one. Used in new kubeconfigs |

### Image cache

The nodes pull images through a cache in K3Nest, so each image is downloaded from the internet only once.

| Variable | Default | Description |
|---|---|---|
| `IMAGE_CACHE_SIZE` | `20` | Maximum size of the cache, in GiB; `0` turns the cache off |
| `IMAGE_CACHE_REGISTRIES` | `docker.io,registry.k8s.io,ghcr.io,quay.io` | Registries whose images are cached, separated by commas |

### External LDAP server

If `LDAP_URL` is set, people sign in with the accounts of your LDAP server, such as OpenLDAP or Active Directory, and the built-in accounts are not
used. In this example, the file `/etc/k3nest/ldap-password` on the host contains the password of the bind account:

```bash
docker run -d --name k3nest … \
  -v /etc/k3nest/ldap-password:/run/secrets/ldap-password:ro \
  -e LDAP_URL=ldaps://ldap.example.com \
  -e LDAP_BASE_DN=ou=people,dc=example,dc=com \
  -e LDAP_BIND_DN=cn=k3nest,ou=services,dc=example,dc=com \
  -e LDAP_BIND_PASSWORD_FILE=/run/secrets/ldap-password \
  ghcr.io/k3nest/k3nest:latest
```

| Variable | Default | Description |
|---|---|---|
| `LDAP_URL` | | URL of the LDAP server, beginning with `ldaps://` or `ldap://`. Several URLs, separated by spaces, are tried in order |
| `LDAP_BASE_DN` | | DN under which K3Nest looks for accounts. Required with `LDAP_URL` |
| `LDAP_BIND_DN` | | DN of the account K3Nest uses to look for people; read access is enough. It needs a password. Without it, K3Nest searches anonymously |
| `LDAP_BIND_PASSWORD_FILE` | | Path of a file in the container with the password of `LDAP_BIND_DN` |
| `LDAP_BIND_PASSWORD` | | Password of `LDAP_BIND_DN`. Set either this or `LDAP_BIND_PASSWORD_FILE`, not both |
| `LDAP_USER_ATTRIBUTE` | `sAMAccountName` or `uid` | Attribute with the name people sign in with |
| `LDAP_USER_FILTER` | `(objectClass=person)` | Filter for the accounts that can sign in |
| `LDAP_ADMIN_FILTER` | | Filter for the accounts that are administrators, such as `(memberOf=cn=admins,ou=groups,dc=example,dc=com)`. They must also match `LDAP_USER_FILTER` |
| `LDAP_START_TLS` | `0` | `1` encrypts `ldap://` connections with StartTLS |
| `LDAP_CA_FILE` | The CAs of the system | Path in the container of the CA certificate used to verify the server, in PEM format |

Accounts that match `LDAP_ADMIN_FILTER` sign in as administrators. Administrators assign roles to all other accounts under **Users and permissions**; an account
without a role cannot sign in. Without `LDAP_ADMIN_FILTER`, no account has a role at first: run `docker exec k3nest k3nest admin link`, open the link it
prints, choose **Emergency sign-in**, and make one of the accounts an administrator.

## Docker Compose

You can also start K3Nest with Docker Compose. Create the network as in step 1 of the quick start, save this file as `compose.yaml`, and run
`docker compose up -d`:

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

## Documentation

The [user guide](docs/guide.md) covers nodes and their roles, LAN IPs, external nodes, existing clusters, users and permissions, HTTPS and reverse
proxies, LDAP, and how to connect `kubectl` and AI tools.

## Building from source

To build the image, you need only Git and Docker:

```bash
git clone https://github.com/k3nest/k3nest.git
cd k3nest
docker build -t k3nest .
```

For development you need Node.js 22.13 or later, Python 3 and a C++ compiler:

```bash
npm install
npm test                 # build and run the tests
npm run dev:sample       # the UI with sample data: http://localhost:8080
npm run dev              # the UI of the K3Nest running at http://localhost, with hot reload
```

| Path | Content |
|---|---|
| `packages/app` | The main process of the container, built with [lakutata](https://github.com/lakutata/lakutata) |
| `packages/ui` | The web UI, built with Next.js |
| `packages/cli` | The `k3nest` command |
| `packages/shared` | Types and rules that the packages share |

## License

K3Nest is released under the [MIT License](LICENSE). The image also contains third-party software, such as QEMU and Helm, which is covered
by its own licenses. For details, see **Settings → Third-party licences** in the UI.
