#!/bin/sh
# Makes the Docker network "lan" the way a NAS has it: a macvlan on a bridge, on a host that filters the packets of its bridges.
# The namespace "router" leads from there to the internet, and is the device in this network that sees K3Nest from outside.
# For a machine that is thrown away afterwards; to be run as root.
set -e
modprobe br_netfilter
sysctl -qw net.bridge.bridge-nf-call-iptables=1 net.ipv4.ip_forward=1
ip link add lan0 type bridge
ip link set lan0 up
ip netns add router
ip link add lan-port type veth peer name lan netns router
ip link set lan-port master lan0 up
ip link add wan-port type veth peer name wan netns router
ip addr add 192.168.91.1/24 dev wan-port
ip link set wan-port up
ip -n router link set lo up
ip -n router addr add 192.168.90.1/24 dev lan
ip -n router link set lan up
ip -n router addr add 192.168.91.2/24 dev wan
ip -n router link set wan up
ip -n router route add default via 192.168.91.1
ip netns exec router sysctl -qw net.ipv4.ip_forward=1
ip netns exec router iptables -t nat -A POSTROUTING -o wan -j MASQUERADE
iptables -t nat -A POSTROUTING -s 192.168.91.0/24 ! -o wan-port -j MASQUERADE
iptables -I DOCKER-USER -i wan-port -j ACCEPT
iptables -I DOCKER-USER -o wan-port -j ACCEPT
docker network create --driver macvlan --subnet 192.168.90.0/24 --gateway 192.168.90.1 --opt parent=lan0 lan
