# k3nest

Run a whole multi-node k3s cluster from one container: the nodes are QEMU/KVM virtual machines, each with its own kernel,
on a network inside the container.

**Status: early development.** The container brings up a k3s cluster, keeps it across restarts and shuts it down cleanly.
There is no management UI, no way to add nodes to a running cluster and no release yet.

## Layout

| Path | Content |
|---|---|
| `packages/app` | The supervisor, a [lakutata](https://github.com/lakutata/lakutata) application: the main process of the container |
| `packages/ui` | The management UI, a Next.js application served by the supervisor |
| `packages/cli` | The `k3nest` command, which calls the supervisor running in the same container |

## Development

Node.js 22.13 or later, Python 3 and a C++ compiler (a dependency compiles a native module when it is installed).

```bash
npm install
npm test               # build the packages and run their tests
npm run dev            # the supervisor without a cluster: the UI on http://127.0.0.1:8080
npm run docker:build   # build the image k3nest:<version>
```

## Running it

On a Linux host with KVM (so far verified with nested virtualization on an Apple silicon Mac, not yet on a real Linux host):

```bash
docker run -d --name k3nest -v k3nest:/storage \
  --device /dev/kvm --device /dev/vhost-net --device /dev/net/tun --cap-add NET_ADMIN \
  -p 127.0.0.1:6443:6443 --stop-timeout 180 k3nest:0.0.1
docker exec k3nest k3nest status                                          # what it is doing, and its nodes
kubectl --kubeconfig <(docker exec k3nest cat /storage/cluster/kubeconfig) get nodes
docker stop k3nest                                                        # powers the nodes off, then exits with 0
```

- The first start downloads an Ubuntu cloud image (about 620 MB) and a k3s release with its images (about 230 MB) into
  `/storage`. The nodes get them from there: adding or resetting one needs no internet.
- To add nodes, create the container again with a larger `NODES`.
- A node whose installation fails or is interrupted, be it by a `docker stop`, is reported and left alone, while the others
  go on. `k3nest status`
  says why. `k3nest rebuild <node>` destroys it and builds it again; with `--force`, also an agent that is installed.
- `--stop-timeout 180` matters: with the 10 seconds Docker gives by default, the nodes are killed before they have
  powered off.
- Without `/dev/kvm` the nodes run on software emulation, which is much slower.
- The kubeconfig and everything else under `/storage/cluster` give full control of the cluster.

| Variable | Default | Meaning |
|---|---|---|
| `NODES` | `2` | The number of nodes. The first is the k3s server, the others are agents |
| `NODE_CPUS`, `NODE_MEM`, `NODE_DISK` | `2`, `2048`, `20G` | The processors, the memory in MiB and the disk of each node |
| `K3S_VERSION` | `v1.37.3+k3s1` | The k3s release of a new cluster. Nodes added later get the version of the server |
| `K3S_DOWNLOAD_URL` | GitHub | Where the releases are downloaded from: `<url>/<version>/<file>` |
| `K3S_INSTALLER_URL` | the k3s sources | The address of the `install.sh` of k3s, which `K3S_DOWNLOAD_URL` does not cover |
| `NET_PREFIX`, `NET_DOMAIN` | `10.89.0`, `k3nest.internal` | The internal network, a /24, and its domain |
| `API_PORT` | `6443` | The port of the container forwarded to the Kubernetes API |
| `SHUTDOWN_TIMEOUT` | `150` | How long the nodes have to power off, in seconds; keep it under the stop timeout |
| `GUEST_ARCH` | the host's | `x86_64` or `aarch64`; KVM needs the architecture of the host |
