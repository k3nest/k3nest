# k3nest

Run a whole multi-node k3s cluster from one container: the nodes are QEMU/KVM virtual machines, each with its own kernel,
on a network inside the container.

**Status: early development.** The container brings up a k3s cluster, keeps it across restarts and shuts it down cleanly.
Nodes are added, removed, rebuilt, resized and given another role while it runs. The management UI is being built. There is
no release yet.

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
npm run dev            # the UI on http://localhost:8080 with hot reload, in front of the k3nest that runs on http://localhost
                       # (another one: CLUSTER=http://<address>). What is done there is real
npm run dev:sample     # the same in front of a sample cluster that does not exist
npm run dev:all -w app # the same with the sign-in: it prints the user names and the password
npm run dev:built -w app # the same with the pages as they were built (npm run build), without hot reload
npm run docker:build   # build the image k3nest:<version>
```

## Running it

On a Linux host with KVM (so far verified with nested virtualization on an Apple silicon Mac, not yet on a real Linux host). The
container gets an address of its own in your local network, and so can each of its virtual machines. Put in your own values for what is
in angle brackets:

```bash
docker network create -d macvlan --subnet <subnet> --gateway <gateway> -o parent=<network card> k3nest-lan
docker run -d --name k3nest -v k3nest:/storage --network k3nest-lan --ip <address of k3nest> \
  --device /dev/kvm --device /dev/vhost-net --device /dev/net/tun --cap-add NET_ADMIN \
  --stop-timeout 180 k3nest:0.0.1
# On another device, http://<address of k3nest>: sign in as admin with the password k3nest, and choose a password of your own at once
docker exec k3nest k3nest node add --role server --yes                    # or on the page Nodes: a new cluster has no node
docker exec k3nest k3nest node list                                       # its nodes; "k3nest status" for a program
docker stop k3nest                                                        # powers the nodes off, then exits with 0
```

- The container is for managing the cluster: the UI is on port 80, the Kubernetes API on 6443. What runs in the cluster is reached at
  the addresses of the nodes (see Addresses in the local network). A new cluster has no ingress controller: install Traefik on the page
  Network, which needs no internet, or any other one with Helm.
- Take addresses that your router does not give out by itself. macvlan needs a wired card as a rule: most Wi-Fi networks refuse it.
- The host itself does not reach the addresses in this network: that is how macvlan works. Other devices do.
- Without a local network, to try k3nest on one machine, publish the ports instead of giving `--network` and `--ip`:
  `-p 127.0.0.1:80:80 -p 127.0.0.1:6443:6443`. The virtual machines have no addresses outside the container then.
- A new cluster is empty. Its nodes are the ones you add, with the role you give them: virtual machines of this host, machines
  of your own elsewhere (see External nodes), or both. The first server makes the cluster.
- The first node to be added downloads an Ubuntu cloud image (about 620 MB) and a k3s release with its images (about 230 MB) into
  `/storage`. The nodes get them from there: adding or rebuilding one needs no internet.
- A node whose installation fails or is interrupted, be it by a `docker stop`, is reported and left alone, while the others
  go on. `k3nest node list` says why. Rebuild it, or remove it. A server that was not finished is switched on with the others
  all the same: etcd may count it already, and then needs it to have a majority.
- It refuses to start with `--network host`.
- Helm begins with the chart repositories of cert-manager (`jetstack`), Prometheus (`prometheus-community`), Grafana
  (`grafana-community`), CloudNativePG (`cnpg`), Valkey (`valkey`) and the storage drivers for NFS and SMB (`csi-driver-nfs`,
  `csi-driver-smb`), which the page Storage installs. They are written down at the first start, and their
  indexes are read after it, or at a later start where there was no internet. One that is removed does not come back.
- External nodes connect to UDP 41641 of the container. Most connections are direct without that port too; it helps where both sides are
  behind a strict NAT.
- `--stop-timeout 180` matters: with the 10 seconds Docker gives by default, the nodes are killed before they have
  powered off.
- Without `/dev/kvm` the nodes run on software emulation, which is much slower.
- The kubeconfig and everything else under `/storage/cluster` give full control of the cluster.

### A cluster that exists already

An empty k3nest can be connected to a cluster it did not make instead of making one: in the UI, Connect a cluster, with the
kubeconfig of an administrator that holds its certificate or token itself. Everything about Kubernetes is then managed as in a
cluster of k3nest; its nodes are only shown. k3nest makes a service account and a few cluster roles there. One container is for
one cluster: to manage another one, start another container, and to stop managing one, remove the container.

### Connecting other tools

On the page Credentials an administrator makes a kubeconfig for `kubectl`, Lens, k9s or a build server: with the rights of an
administrator, to view the whole cluster, or to view or edit one namespace, for a day up to a year or until it is revoked.
k3nest shows it once and does not keep it. Each one can be revoked alone, at once. The tools speak to the API server itself. A server that is an external
node is reached right at its own port 6443, also while k3nest is off. One that is a virtual machine is reached through the port
6443 of the container. Where that port is published under another number, set `API_PUBLIC_PORT`.

### AI tools

k3nest is an MCP server: Claude Code, Cursor, Trae and other AI tools connect to `/mcp` on the port of the UI. On the page Credentials an
administrator makes a token for one of the accounts. The tool may do what this account may at the time, changes included: what it may
not do is refused by k3nest or by Kubernetes, and what it changes is in the audit log under the account. Give it an account of its own,
with the role and the namespaces it needs. Its tools say what is wrong in the cluster and why, read and change Kubernetes objects, read
logs, run commands in containers, and show the nodes, the operations and the usage of the last hours. They read Secrets without their
values. What takes a password in the UI, such as removing a node, is only done there.

```json
{"mcpServers": {"k3nest": {"type": "http", "url": "http://<address>/mcp", "headers": {"Authorization": "Bearer <token>"}}}}
```

Without a token nothing is open. What the tool reads goes to the provider of its AI. Over plain HTTP the token can be read by others in
the same network: see `UI_TLS`.

### Nodes

```bash
docker exec k3nest k3nest node add --count 2 --memory 4096    # shows whether this host has room, and does nothing; agents,
                                                              # or servers with --role server
docker exec k3nest k3nest node add --count 2 --memory 4096 --yes
docker exec k3nest k3nest node remove node2                   # shows what would move, wait or be lost
docker exec k3nest k3nest node remove node2 --yes --lose localVolumes
docker exec k3nest k3nest node rebuild node2 --yes            # a new disk under the same name
docker exec k3nest k3nest node start node2                    # a node whose machine has ended
docker exec k3nest k3nest operations                          # what is being done, and what was done
docker exec k3nest k3nest operation <id> cancel               # or continue, force, retry, restore
```

- Without `--yes`, a command only shows its plan. What would be lost has to be named, one by one, with `--lose`.
- Removing and rebuilding first move the pods away, with the rules of `kubectl drain`. A PodDisruptionBudget that does not
  allow it is waited for; after five minutes the operation asks what to do.
- Until the disk is deleted, or a server has left etcd, an operation can be taken back. When the container ends in the middle, it waits for a decision
  after the next start; only a deletion that had begun is finished.
- The only server of a cluster is never removed as long as there are other nodes. Add another one first, or make an agent a
  server: the control plane moves with it. The database is etcd, also with a single server.
- The pages use the names of Kubernetes: a server of k3s is a control plane node there, and an agent a worker node.
- On the page Nodes the nodes stand by their role. Dragging one to the other role, adding, resizing and removing are only
  planned there, and done in one go after you have seen what they do. They are carried out one after the other, new nodes
  first; when one of them does not succeed, the rest waits for a decision.
- A node that gets another role stays the same node, and its containers go on. A virtual machine that gets another size is
  shut down and started again; its disk can only grow. While one of two servers is off, Kubernetes does not answer.
- When more than half of the servers are lost for good, Kubernetes answers no more. The menu of a server that is left, on the
  page Nodes, then offers to recover the cluster on it: the cluster goes on with the data of this server, and the others are
  switched off and no longer part of it, to be rebuilt or removed. Do it only when they cannot come back.
- The nodes are in `/storage/cluster/nodes.json`. The `NODE_` variables say what a new node is like unless you say otherwise. The
  number of a node that was removed is not used again.
- To start all over, stop the container and delete `/storage/nodes` and `/storage/cluster`.

### Addresses in the local network

Each virtual machine can have an address in the local network of the container: enter it when you add the machine, or on its page. Other
devices then reach what runs on this node there, be it a browser or a proxy that spreads the requests over the nodes.

- Every port of the node is open there: those of Services of the types `NodePort` and `LoadBalancer`, whatever they are. Closed are
  22, 2379 to 2381, 6443, 10248 to 10260 and 8472/udp. The applications see the address of the device that asks.
- The addresses are kept with the nodes. They work as long as the container is in the network they are of.

### External nodes

Machines on your network or in the cloud can join the cluster as servers or agents, also without any virtual machine. They
reach each other and the virtual machines through a Tailscale network of your own headscale server; neither the services nor
the relays of Tailscale itself are used.

1. In the UI, under Nodes → Network for external nodes, let k3nest install headscale on a host of its own: give its public IP
   address and a user who may use sudo (or root). It needs Debian 12 or Ubuntu 22.04 and later with systemd, and TCP 443 and UDP
   3478 open; no domain name, no Docker, and it downloads nothing. headscale runs there with its own relay and a self-signed
   certificate, which every machine k3nest adds is told to trust. The host is not a node, and k3nest does not come back to it.

   Or connect one you have: give the address of headscale, a name for the cluster and an API key (`headscale apikeys create`),
   with its root certificate where that is self-signed, or the file another k3nest has exported. The test changes nothing; saving makes the container a member of the network, as
   `<name>-router`, which offers the internal network and the pods of the virtual machines. k3nest approves these routes
   with the key.
   Several clusters can share one headscale. Each needs ranges of its own: a cluster without a node gets free ones by itself when
   it joins.
2. Under Nodes → Add node → External machine, give its SSH address, a user who may use sudo (or root) and the password or
   a private key. Compare the host key it shows with `ssh-keygen -lf` on the machine before going on. The machine is then
   checked without changing anything: Debian 12 or Ubuntu 22.04 and later with systemd and cgroup v2, x86_64 or arm64, and
   no Kubernetes, k3s or Tailscale on it already.
3. k3nest makes an account `k3nest` there with a key of its own and sudo, and forgets the password. It copies k3s and
   Tailscale from the container (the machine downloads nothing), joins it to the network, installs k3s in its role (an
   agent with a join token of its own), approves the range of its pods, and tests that pods on both sides reach each other.

Whoever administers the cluster can do anything on such a machine. Removing the node moves its pods away and unregisters it,
in the cluster and in the network. The machine itself is not touched: k3s, Tailscale and the account stay on it, and it can
be added again only once they are taken off there.

### Options

| Variable | Default | Meaning |
|---|---|---|
| `NODE_CPUS`, `NODE_MEM`, `NODE_DISK` | `2`, `2048`, `20G` | The processors, the memory in MiB and the disk of a new node, unless you say otherwise |
| `K3S_VERSION` | `v1.37.3+k3s1` | The k3s release of a new cluster. Nodes added later get the version of the server |
| `K3S_DOWNLOAD_URL` | GitHub | Where the releases are downloaded from: `<url>/<version>/<file>`. What is chosen in the settings of the UI, where the mirror for China is offered too, comes before it |
| `K3S_INSTALLER_URL` | the k3s sources | The address of the `install.sh` of k3s, which `K3S_DOWNLOAD_URL` does not cover |
| `NET_PREFIX`, `NET_DOMAIN` | `10.89.0`, `k3nest.internal` | The internal network, a /24, and its domain. Fixed once there is a node |
| `POD_CIDR`, `SERVICE_CIDR` | `10.42.0.0/16`, `10.43.0.0/16` | The addresses of the pods and of the services. Fixed once there is a node; until then they can be chosen on the page Nodes too |
| `API_PORT` | `6443` | The port of the container forwarded to the Kubernetes API |
| `API_PUBLIC_PORT` | as `API_PORT` | The port it is published at, for the addresses in new credentials |
| `IMAGE_CACHE_SIZE` | `20` | The most the image cache keeps under `/storage/cache/images`, in GiB; `0` for no cache. The nodes pull through it, and from the registry itself where it is not there or cannot be reached; a supervisor that hangs makes pulls wait. It keeps only what is read without a password. It does not look at the free space of the volume, which the disks of the nodes share |
| `IMAGE_CACHE_REGISTRIES` | `docker.io,registry.k8s.io,ghcr.io,quay.io` | The registries it stands in for. Nodes made before a change keep the list they were made with |
| `SHUTDOWN_TIMEOUT` | `150` | How long the nodes have to power off, in seconds; keep it 20 or more under the stop timeout |
| `UI_PORT` | `80` | The port of the management UI in the container; `443` where `UI_TLS` turns HTTPS on |
| `UI_PUBLIC_PORT` | the same | The port of the host you published it at: `8000` with `-p 8000:80` |
| `UI_HOSTNAMES` | | The names and addresses you open the UI at, separated by commas: `nas.lan,192.168.1.20` |
| `UI_TLS` | `off` | `off`: HTTP. `self`: HTTPS with a certificate signed by a CA of this k3nest. `files`: HTTPS with your own, in `UI_TLS_CERT_FILE` and `UI_TLS_KEY_FILE`, read again when they change |
| `UI_TRUSTED_PROXIES` | | The addresses or networks of reverse proxies whose `X-Forwarded-*` headers are believed |
| `UI_SESSION_IDLE`, `UI_SESSION_MAX` | `1h`, `12h` | When a session ends: without use (`0`: never), and in any case |
| `UI_SIGNIN_FAILURES` | `5` | The wrong passwords for an account within 15 minutes that close its form for the rest of them |
| `UI_SIMPLE_PASSWORDS` | | `1`: accept any password, such as `12345678`. For a test environment only |
| `GUEST_ARCH` | the host's | `x86_64` or `aarch64`; KVM needs the architecture of the host |

### An LDAP server of your own

With `LDAP_URL` the accounts are those of your server, such as OpenLDAP or Active Directory, instead of the built-in ones: never both.
k3nest only reads there and checks passwords. Accounts are created, disabled and given passwords in the tool of that server; what they
may do in k3nest is still chosen on the page Users and permissions, and an account without a role cannot sign in. A session that is open
ends within five minutes when the account is deleted or disabled there; a changed password ends none.

| Variable | Default | Meaning |
|---|---|---|
| `LDAP_URL` | | `ldaps://ldap.example.com`. Several, separated by spaces, are tried in this order |
| `LDAP_BASE_DN` | | Where the accounts are: `ou=people,dc=example,dc=com` |
| `LDAP_BIND_DN` | | The account k3nest looks for people with; reading is enough. Without it k3nest names nobody, which many servers refuse |
| `LDAP_BIND_PASSWORD` or `LDAP_BIND_PASSWORD_FILE` | | Its password, or a file with it. `docker inspect` shows variables to everybody who can use Docker, so the file is better |
| `LDAP_USER_ATTRIBUTE` | `sAMAccountName` or `uid` | The attribute people sign in with |
| `LDAP_USER_FILTER` | `(objectClass=person)` | Who can be found and sign in |
| `LDAP_START_TLS` | `0` | `1`: turn TLS on over `ldap://` |
| `LDAP_CA_FILE` | the usual CAs | The certificate of the CA of the server, in PEM. A certificate that cannot be verified is always refused |

Nobody has a role at first: open `k3nest admin link`, sign in for an emergency, and appoint an administrator on the page Users and
permissions. While the server does not answer nobody can sign in, but open sessions go on, and the link still works. Over `ldap://`
without `LDAP_START_TLS` the passwords cross the network as they are.

With Active Directory, `LDAP_BIND_DN` may also be `name@example.com`, and `LDAP_USER_ATTRIBUTE=userPrincipalName` lets people sign in
that way. Use `ldaps://` or `LDAP_START_TLS=1`, as it usually takes no password without TLS. Tried with OpenLDAP and a domain controller
of Samba, not yet with one of Microsoft.

### The management UI

- A new k3nest has one account, `admin` with the password `k3nest`. Everybody knows that password, so nothing works before it is
  changed. Sign in as soon as it runs: until then anybody in the network can.
- `k3nest admin link` prints a link that works once, within 15 minutes. It sets a new password for an administrator who has forgotten
  it, or opens an emergency session of an hour.
- Administrators give each user a role on the page Users and permissions. A viewer sees everything but the content of Secrets. An
  operator can also start nodes, and change what is in the namespaces chosen for that operator, Secrets included. An
  administrator can do everything. k3nest keeps this in `/storage/ui`, and Kubernetes enforces it: each such namespace gets a RoleBinding
  named `k3nest:operators`.
- A namespace that somebody may change who is no administrator gets the Pod Security level `baseline`, unless it has one: nobody can make
  privileged pods there, or pods with directories of the node, as these are root on the node and control the whole cluster. The window
  for the rights names the pods that do not fit, and the service accounts of the namespace that have rights in the whole cluster: who may
  change the namespace can use those. The level is changed in the menu of the namespace.
- The links are made with the address of the container in the local network, or with the first name in `UI_HOSTNAMES`. Where the port is
  published under another number, name it in `UI_PUBLIC_PORT`: `-p 127.0.0.1:8000:80 -e UI_PUBLIC_PORT=8000`.
- Over HTTP, passwords and everything on the pages cross the network as they are: fine on the machine itself and in a network
  you trust. Use HTTPS elsewhere: a reverse proxy in front of k3nest (see `UI_TRUSTED_PROXIES`), or `UI_TLS`,
  which opens the UI on port 443.
- With `UI_TLS=self` the browser does not know the CA of k3nest and warns. Compare the fingerprint with the one `k3nest admin link`
  prints, or install `https://<address>/ca.crt` on your devices: it is good for your `UI_HOSTNAMES` and for private addresses
  only. A host name added later needs a new CA, which has to be installed again; a private address does not.
- The name and the logo at the top left, in the tab of the browser and on the sign-in page can be changed on the page Settings.
- The built-in accounts are in `/storage/ui/accounts.ldif`, and who did what in `/storage/audit`, for twelve months. When the accounts
  are damaged or missing, or the file that says who may do what, `k3nest admin restore-accounts` takes their copy, which is as new as the
  last change.
- Give the UI a host name of its own if you use one: browsers send the cookies of a host to all its ports. The cookie alone opens nothing.
- `UI_TRUSTED_PROXIES` names the proxies whose word is taken for who asks and whether HTTPS is used. Never name the gateway of
  the Docker network, nor a whole network with it, while the port of the UI is published: what comes in through a published
  port can have the address of that gateway, and anybody could then claim any address. Give the proxy a fixed address in a
  network of its own, name only that, and do not publish the port.
- The nodes and their pods cannot reach the UI inside the container. Where you publish its port on the host instead, k3nest closes the
  ways it knows to that port, the gateway of Docker and the addresses in `UI_HOSTNAMES`, but not the others: there they are like any machine
  in your network, and the sign-in has to hold.
- What is ordered and decided about nodes is in the audit log too, with who did it. Removing a node, or rebuilding one that
  works, asks for the password again.
