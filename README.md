# k3nest

Run a whole multi-node k3s cluster from one container: the nodes are QEMU/KVM virtual machines, each with its own kernel,
on a network inside the container.

**Status: early development, not usable yet.** The supervisor is a skeleton; the behaviour it has to reproduce is in the
shell prototype in `spike/`, which does boot a working cluster and is removed once the supervisor has caught up.

## Layout

| Path | Content |
|---|---|
| `packages/app` | The supervisor, a [lakutata](https://github.com/lakutata/lakutata) application: the main process of the container |
| `packages/ui` | The management UI, a Next.js application served by the supervisor |
| `packages/cli` | The `k3nest` command, which calls the supervisor running in the same container |
| `spike` | The shell prototype |

## Development

Node.js 22.13 or later, Python 3 and a C++ compiler (a dependency compiles a native module when it is installed).

```bash
npm install
npm test               # build the packages and run their tests
npm run dev            # the supervisor without a cluster: the UI on http://127.0.0.1:8080
npm run docker:build   # build the image k3nest:<version>
```

```bash
docker run -d --name k3nest --cap-add NET_ADMIN --device /dev/net/tun k3nest:0.0.1
docker exec k3nest k3nest status
docker stop k3nest
```
