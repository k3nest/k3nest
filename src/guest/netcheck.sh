#!/bin/sh
# Guest network self-check; results go to the serial console as K3NEST-CHECK lines.
# Placeholders (__X__) are filled in by seed.sh.
exec > /dev/console 2>&1
say() { echo "K3NEST-CHECK $*"; }
say "addr: $(ip -4 -o addr show scope global | awk '{print $2, $4}')"
say "route: $(ip route show default)"
if ping -c1 -W3 __GW__ >/dev/null 2>&1; then say "ping-gw: ok"; else say "ping-gw: FAIL"; fi
say "dns get.k3s.io: $(getent hosts get.k3s.io | head -1)"
say "https get.k3s.io: $(curl -sS -o /dev/null -w '%{http_code}' --max-time 30 https://get.k3s.io 2>&1)"
for peer in __PEERS__; do
  fq="$peer.__DOMAIN__"; n=0
  until ping -c1 -W2 "$fq" >/dev/null 2>&1 || [ "$n" -ge 60 ]; do n=$((n + 1)); sleep 2; done
  if [ "$n" -lt 60 ]; then say "ping $fq: ok ($(getent hosts "$fq" | awk '{print $1}'), after $n retries)"
  else say "ping $fq: FAIL"; fi
done
say "netcheck done"
