#!/bin/sh
# Checks the network of a node on its first boot. The results go to the serial console as K3NEST-CHECK lines, and from
# there to the log of the container: nothing secret may be printed. The placeholders (__X__) are filled in by lib/seed.ts.
exec > /dev/console 2>&1
say() { echo "K3NEST-CHECK $*"; }
say "addr: $(ip -4 -o addr show scope global | awk '{print $2, $4}')"
say "route: $(ip route show default)"
if ping -c1 -W3 __GW__ >/dev/null 2>&1; then say "ping-gw: ok"; else say "ping-gw: FAIL"; fi
for peer in __PEERS__; do
  fq="$peer.__DOMAIN__"; n=0
  until ping -c1 -W2 "$fq" >/dev/null 2>&1 || [ "$n" -ge 60 ]; do n=$((n + 1)); sleep 2; done
  if [ "$n" -lt 60 ]; then say "ping $fq: ok ($(getent hosts "$fq" | awk '{print $1}'), after $n retries)"
  else say "ping $fq: FAIL"; fi
done
# Not needed to install k3s, only to pull the images of the workloads: 401 is the answer expected
say "https registry-1.docker.io: $(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 https://registry-1.docker.io/v2/ 2>&1)"
say "netcheck done"
