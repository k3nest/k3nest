# User guide

English | [简体中文](guide.zh-CN.md) · [Back to the README](../README.md)

- [Nodes](#nodes)
- [LAN IPs](#lan-ips)
- [External nodes](#external-nodes)
- [Existing clusters](#existing-clusters)
- [Signing in, users and permissions](#signing-in-users-and-permissions)
- [HTTPS and reverse proxies](#https-and-reverse-proxies)
- [External LDAP server](#external-ldap-server)
- [kubectl and other tools](#kubectl-and-other-tools)
- [AI tools](#ai-tools)
- [Helm](#helm)

## Nodes

A new cluster has no nodes. You add them and choose the role of each: virtual machines on this host, machines elsewhere (see
[External nodes](#external-nodes)), or both. The first control plane node creates the cluster.

You manage nodes on the **Nodes** page. Virtual machines can also be managed on the command line:

```bash
docker exec k3nest k3nest node add --count 2 --memory 4096    # check whether the host has room; changes nothing
docker exec k3nest k3nest node add --count 2 --memory 4096 --yes
docker exec k3nest k3nest node add --role server --yes        # add a control plane node; the default is a worker node
docker exec k3nest k3nest node remove node2                   # show what would be moved, have to wait or be lost
docker exec k3nest k3nest node remove node2 --yes --lose localVolumes
docker exec k3nest k3nest node rebuild node2 --yes            # rebuild under the same name, with a new disk
docker exec k3nest k3nest node start node2                    # start a virtual machine that has stopped
docker exec k3nest k3nest operations                          # list current and past operations
docker exec k3nest k3nest operation <id> cancel               # or: continue, force, retry, restore
```

- Without `--yes`, a command only shows its plan. If something would be lost, you have to accept each loss by name with `--lose`.
- Before a node is removed or rebuilt, its pods are evicted under the same rules as with `kubectl drain`. If a PodDisruptionBudget blocks an
  eviction, K3Nest waits. After five minutes, the operation asks you how to proceed.
- You can cancel an operation until the disk is deleted or, for a control plane node, until the node has left etcd. If the container stops during an
  operation, the operation waits for your decision after the next start. Only a deletion that has already begun is completed automatically.
- You cannot remove the only control plane node while the cluster has other nodes. First add another control plane node, or change a worker node
  into one: the control plane then moves to it. The database is always etcd, even with a single control plane node.
- A control plane node is what k3s calls a server, and a worker node is what k3s calls an agent. The `--role` option uses the names of k3s.
- The **Nodes** page groups nodes by role. Adding, resizing or removing a node, or dragging it to the other role, is only planned at first. Nothing
  happens until you have reviewed the changes and applied them. They are then carried out one after the other, new nodes first. If one fails, the
  others wait for your decision.
- When its role changes, a node stays the same node and its containers keep running. Resizing a virtual machine shuts it down and starts it again,
  and its disk can only grow. In a cluster with two control plane nodes, the Kubernetes API is unavailable while one of them is off.
- If more than half of the control plane nodes are permanently lost, the Kubernetes API stops responding. You can then recover the cluster from a
  remaining one: open its menu on the **Nodes** page and choose **Recover the cluster on this node…**. The cluster continues with the data of this
  node. The other control plane nodes are shut down and no longer belong to the cluster; you can then rebuild or remove them. Do this only if they
  cannot be brought back.
- Volumes of the storage class `local-path` are stored on the disk of one node and are deleted with it. To keep the data, first press **Move** on the
  volume claim and choose another node. Workloads that use the volume are stopped until the data has been copied and verified. Databases managed by
  an operator, such as CloudNativePG, replicate their data themselves and do not need this.
- If the installation of a node fails or is interrupted, for example by `docker stop`, the node is marked as failed and left as it is, and the other
  nodes continue. `docker exec k3nest k3nest node list` shows the reason. Rebuild the node or remove it. A control plane node whose installation was
  not completed is still started with the others, because etcd may already count it as a member and need it for a majority.
- The list of nodes is stored in `/storage/cluster/nodes.json`. The default size of new nodes is set with
  [environment variables](../README.md#environment-variables). The number of a removed node is not used again.
- To start over, stop the container and delete `/storage/nodes` and `/storage/cluster`. This deletes the cluster and all its data:
  `docker run --rm -v k3nest:/storage --entrypoint rm ghcr.io/k3nest/k3nest:latest -rf /storage/nodes /storage/cluster`.

## LAN IPs

Each virtual machine can have its own IP address in the local network of the container. Enter it when you add the machine, or later on the page of the
node. Other devices can then reach the applications on this node at that address, for example with a browser or through a load balancer in front of the
nodes.

- The host that runs K3Nest cannot reach these addresses, because of a limitation of macvlan. Other devices are not affected.
- All ports of the node are open at its LAN IP, including those of Services of the types `NodePort` and `LoadBalancer`. The exceptions are TCP ports 22,
  2379–2381, 6443 and 10248–10260, and UDP port 8472. Applications see the real address of the client.
- The addresses are stored with the nodes. An address works only while the container is connected to the network it belongs to.

## External nodes

Machines in your network or in the cloud can join the cluster as control plane nodes or worker nodes. A cluster can also consist of external machines
only. The machines reach each other and the virtual machines through a Tailscale network managed by your own server with
[headscale](https://github.com/juanfont/headscale), an open-source control server for Tailscale. K3Nest does not use the services or relays of
Tailscale itself.

1. Open **Nodes → Network for external nodes** and set up the network in one of two ways:

   - **Install headscale on a host**: Enter the public IP address of the host and a user who can use sudo (or root). The host needs Ubuntu 22.04 or
     Debian 12, or later, with systemd. TCP port 443 and UDP port 3478 must be open. It needs neither a domain name nor Docker, and it downloads
     nothing. headscale runs there with its own relay and a self-signed certificate, which every machine added by K3Nest trusts. This host cannot be a
     node, and K3Nest does not manage it after the installation.
   - **Connect an existing headscale**: Enter its address and an API key, created with `headscale apikeys create`. If headscale uses a self-signed
     certificate, also enter its root certificate. Alternatively, import the file exported by another K3Nest. Testing the connection changes nothing.
     When you save, the container joins the network as `k3nest-router`, or under another name if this one is taken. It advertises the internal network
     and the pod ranges of the virtual machines, and K3Nest approves these routes with the API key.

   Several clusters can share one headscale, but their address ranges must not overlap. A cluster without nodes switches to free ranges automatically
   when it joins.
2. Open **Nodes → Structure**, press **Add node** and select **External machine**. Enter the SSH address, a user who can use sudo (or root), and the
   password or a private key. Before you continue, compare the host key shown with the output of `ssh-keygen -lf` on the machine. K3Nest then checks
   the machine without changing anything. It needs Ubuntu 22.04 or Debian 12, or later, with systemd and cgroup v2, on x86_64 or arm64. Kubernetes,
   k3s and Tailscale must not be installed on it.
3. K3Nest creates the account `k3nest` on the machine, with its own SSH key and sudo permissions, and does not keep the password you entered. It
   copies k3s and Tailscale from the container, so the machine downloads nothing. It then joins the machine to the network, installs k3s with the
   chosen role (each worker node gets its own join token), approves the pod range of the node, and checks that pods on both sides can reach each other.

Cluster administrators have full control of external machines. When you remove an external node, its pods are evicted, and the node is removed from the
cluster and from the network. The machine itself is not changed: k3s, Tailscale and the account stay on it, and must be uninstalled before you can add
the machine again.

External nodes connect to UDP port 41641 of the container. Most of them connect directly even if this port cannot be reached. Opening it helps when
both sides are behind a strict NAT.

## Existing clusters

A K3Nest without nodes can manage an existing cluster instead of creating one. Press **Connect a cluster** and enter the kubeconfig of an administrator,
which must contain the certificate or the token itself. You can then manage the Kubernetes resources as in a cluster created by K3Nest, but its nodes
are only shown. K3Nest creates a service account and a few cluster roles and bindings in that cluster.

Each K3Nest container manages one cluster. To manage another cluster, start another container. To stop managing a cluster, remove the container.

## Signing in, users and permissions

- A new K3Nest has one account, `admin`, with the password `k3nest`. This password is public, so you have to change it before you can do anything
  else. Sign in as soon as K3Nest is running: until then, anyone in the network can do so.
- `docker exec k3nest k3nest admin link` prints a link that works once and expires after 15 minutes. Use it to reset the password of an
  administrator, or for an emergency sign-in of one hour.
- Administrators assign roles on the **Users and permissions** page:
  - **Viewer**: can view everything except the content of Secrets.
  - **Operator**: can also start nodes and change the resources in selected namespaces, including their Secrets.
  - **Administrator**: can do everything.

  The permissions are stored in `/storage/ui` and enforced by Kubernetes. Each selected namespace gets a RoleBinding named `k3nest:operators`.
- When someone other than an administrator is allowed to change a namespace, K3Nest sets its Pod Security level to `baseline`, unless a level is
  already set. Nobody can then create privileged pods there, or pods that mount directories of the node. Such pods have root access to the node, and
  with it control of the whole cluster. The window for assigning permissions lists the pods that violate this limit. It also lists the service
  accounts of the namespace that have permissions in the whole cluster, because anyone who can change the namespace can use them. To change the
  limit, choose **Security limit of pods** in the menu of the namespace.
- The audit log also records operations on nodes and the decisions made about them, with the name of the user. Removing a node, or rebuilding one that
  works, requires your password again.
- The built-in accounts are stored in `/storage/ui/accounts.ldif`. The audit log is stored in `/storage/audit` and kept for twelve months. If the file
  with the accounts or the one with the permissions is damaged or missing, run `docker exec k3nest k3nest admin restore-accounts`. This restores a
  copy that is as recent as the last change.
- You can change the name and the logo at the top left, in the browser tab and on the sign-in page under **Settings**.
- The kubeconfig and the other files in `/storage/cluster` give full control of the cluster. Keep them safe.

## HTTPS and reverse proxies

- With HTTP, passwords and the content of the pages are sent unencrypted. Use it only on the host itself or in a network you trust. Otherwise use
  HTTPS: put a reverse proxy in front of K3Nest (see `UI_TRUSTED_PROXIES`), or set `UI_TLS`, which serves the UI on port 443.
- With `UI_TLS=self`, browsers show a warning because they do not trust the CA of K3Nest. Compare the fingerprint of the certificate with the one
  printed by `docker exec k3nest k3nest admin link`, or install `https://<address>/ca.crt` on your devices. On an iPhone, live data works only if this
  certificate is installed and trusted. The CA is valid only for the names in `UI_HOSTNAMES` and for private addresses. If you add a host name later,
  K3Nest needs a new CA, which you have to install again. This does not apply to a new private address.
- One-time links use the address of the container in the local network, or the first name in `UI_HOSTNAMES`. If the UI is published at a different
  port, set `UI_PUBLIC_PORT`, for example: `-p 127.0.0.1:8000:80 -e UI_PUBLIC_PORT=8000`.
- If you use a host name, give the UI one of its own, because browsers send the cookies of a host to all its ports. The cookie alone does not give
  access.
- `UI_TRUSTED_PROXIES` lists the reverse proxies from which K3Nest accepts the address of the client and the protocol. While the port of the UI is
  published, never list the gateway of the Docker network or a network that contains it. Requests through a published port can come from the address of
  that gateway, so anyone could pretend to have any address. Give the proxy a fixed address in a separate network, list only that address, and do not
  publish the port.
- Nodes and pods cannot reach the UI inside the container. If you publish its port on the host, K3Nest blocks the ways to that port that it knows: the
  Docker gateway and the addresses in `UI_HOSTNAMES`. Over any other way, nodes and pods are treated like any other machine in your network, and only
  the sign-in protects the UI.

## External LDAP server

The variables are described in the [README](../README.md#external-ldap-server). If `LDAP_URL` is set, K3Nest uses the accounts of your server, such as
OpenLDAP or Active Directory, instead of the built-in accounts. The two cannot be combined. K3Nest only reads accounts and checks passwords. You create
and disable accounts and set passwords on the LDAP server, and assign permissions on the **Users and permissions** page of K3Nest. An account without a
role cannot sign in. If an account is deleted or disabled on the server, its open sessions end within five minutes. Changing a password does not end
any session.

With `LDAP_ADMIN_FILTER`, your LDAP server determines who is an administrator. Accounts that match the filter need no role in K3Nest, and their role
cannot be changed in K3Nest. Once an account no longer matches, it loses the role and its sessions end within five minutes. A role assigned in K3Nest
before is not restored and has to be assigned again.

Without `LDAP_ADMIN_FILTER`, no account has a role at first. Run `docker exec k3nest k3nest admin link`, open the link, choose **Emergency sign-in**,
and appoint an administrator on the **Users and permissions** page. While the LDAP server cannot be reached, nobody can sign in with an account, but
open sessions continue and one-time links still work. With `ldap://` and without `LDAP_START_TLS`, passwords are sent unencrypted.

With Active Directory, `LDAP_BIND_DN` can also have the form `name@example.com`. With `LDAP_USER_ATTRIBUTE=userPrincipalName`, people sign in with names
of this form. Active Directory usually rejects passwords sent without encryption, so use `ldaps://` or `LDAP_START_TLS=1`.

## kubectl and other tools

On the **Credentials** page, an administrator can create a kubeconfig for `kubectl`, Lens, k9s or a build server. Its permission is **Administrator**,
**View the whole cluster**, **Edit one namespace** or **View one namespace**. It is valid for one day to one year, or until it is revoked. K3Nest shows
it only once and does not store it. Each credential can be revoked separately, with immediate effect.

These tools connect directly to the Kubernetes API server. If the control plane node is an external machine, they use port 6443 of that machine, even
while K3Nest is stopped. If it is a virtual machine, they use port 6443 of the container. If that port is published under a different number, set
`API_PUBLIC_PORT`.

## AI tools

K3Nest includes an MCP (Model Context Protocol) server. Claude Code, Cursor, Trae and other AI tools connect to it at `/mcp` on the port of the UI.

On the **Credentials** page, an administrator creates a token for one of the accounts. The AI tool has the permissions this account has at the time,
including permission to make changes. K3Nest or Kubernetes refuses anything else, and changes are recorded in the audit log under this account. Create
a separate account for the AI tool, with only the role and the namespaces it needs.

AI tools can:

- find out what is wrong in the cluster, and why
- read and change Kubernetes objects; the values of Secrets are not shown
- read logs and run commands in containers
- view the nodes, the operations and the resource usage of the last hours
- start nodes, move volumes, and answer operations that wait for a decision

Adding and removing nodes, managing users and similar tasks are possible only in the UI.

```json
{"mcpServers": {"k3nest": {"type": "http", "url": "http://<address>/mcp", "headers": {"Authorization": "Bearer <token>"}}}}
```

Without a token, there is no access. Whatever the AI tool reads is sent to its AI provider. With plain HTTP, others in the same network can read the
token: see [HTTPS and reverse proxies](#https-and-reverse-proxies).

## Helm

These chart repositories are set up from the start: cert-manager (`jetstack`), Prometheus (`prometheus-community`), Grafana (`grafana-community`),
CloudNativePG (`cnpg`), Valkey (`valkey`), metrics-server (`metrics-server`), the storage drivers for NFS and SMB (`csi-driver-nfs`,
`csi-driver-smb`), `longhorn` and `piraeus`. The **Add-ons** page installs some of these components with values that suit the cluster.

K3Nest adds the repositories at the first start and then downloads their indexes. If there is no internet connection, it does so at a later start. A
repository you remove is not added again.
