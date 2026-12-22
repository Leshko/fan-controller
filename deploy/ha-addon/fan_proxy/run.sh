#!/bin/sh
# Forwards Home Assistant ingress to the fan controller. Supervisor strips the
# ingress prefix from the path and names it in X-Ingress-Path, which the
# controller uses for its page's base address.
set -e
SERVER=$(jq -r .server /data/options.json)
SERVER=${SERVER%/}
mkdir -p /run/nginx
cat > /etc/nginx/http.d/default.conf <<CONF
server {
  listen 8099;
  # Only Home Assistant's ingress may connect.
  allow 172.30.32.2;
  deny all;
  location / {
    proxy_pass $SERVER;
    proxy_http_version 1.1;
    proxy_set_header X-Ingress-Path \$http_x_ingress_path;
    proxy_set_header Connection "";
    # The live-update stream must not be held back.
    proxy_buffering off;
    proxy_read_timeout 1h;
  }
}
CONF
echo "Forwarding to $SERVER"
exec nginx -g 'daemon off; error_log /dev/stderr warn;'
