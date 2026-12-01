#!/usr/bin/env bash
# 跑山计时 · 云服务器一键部署（Ubuntu/Debian + nginx + Let's Encrypt）
#
# 用法：
#   1. 把整个项目拷到服务器，例如：scp -r 跑山计时 root@IP:/opt/paoshan
#   2. ssh 进去后执行：  bash /opt/paoshan/deploy/deploy.sh 你的域名 你的邮箱
#   3. 没有域名时（仅内网/自测）：bash deploy.sh --no-https
#
# 需要：root 权限、域名已解析到本机公网 IP、80/443 端口开放
set -e

DOMAIN="$1"
EMAIL="$2"
NO_HTTPS=0
[ "$1" = "--no-https" ] && NO_HTTPS=1

APP_DIR=/opt/paoshan
cd "$APP_DIR" || { echo "找不到 $APP_DIR"; exit 1; }

echo "==> 1/6 安装依赖"
if ! command -v node >/dev/null 2>&1; then
  apt-get update
  apt-get install -y curl ca-certificates
  curl -fsSL https://deb.nodesource.com/setup_20.x | bash -
  apt-get install -y nodejs
fi
node -v || { echo "Node 安装失败"; exit 1; }
command -v nginx >/dev/null || apt-get install -y nginx
command -v rsync >/dev/null || apt-get install -y rsync

echo "==> 2/6 准备目录和数据"
mkdir -p "$APP_DIR/data" /var/www/html
chmod 700 "$APP_DIR/data"

echo "==> 3/6 注册 systemd 服务"
cp "$APP_DIR/deploy/paoshan.service" /etc/systemd/system/paoshan.service
systemctl daemon-reload
systemctl enable paoshan
systemctl restart paoshan
sleep 1
curl -fsS http://127.0.0.1:8126/api/health >/dev/null && echo "   服务已启动" || { echo "服务没起来，看 journalctl -u paoshan -n 50"; exit 1; }

if [ "$NO_HTTPS" = "1" ]; then
  echo "==> 完成（未配置 HTTPS）"
  echo "    访问：http://<服务器IP>:8126"
  echo "    注意：没有 HTTPS，浏览器拿不到定位，只能用来调试。"
  exit 0
fi

[ -z "$DOMAIN" ] && { echo "用法: bash deploy.sh 域名 邮箱   （或 --no-https）"; exit 1; }

echo "==> 4/6 配置 nginx"
sed "s/__DOMAIN__/$DOMAIN/g" "$APP_DIR/deploy/nginx-paoshan.conf" > /etc/nginx/sites-available/paoshan.conf
# 先用 HTTP-only 配置起 nginx，才能签发证书
cat > /etc/nginx/sites-available/paoshan-http.conf <<HTTPCONF
server {
    listen 80;
    server_name $DOMAIN;
    location /.well-known/acme-challenge/ { root /var/www/html; }
    location / { return 301 https://\$host\$request_uri; }
}
HTTPCONF
rm -f /etc/nginx/sites-enabled/default
ln -sf /etc/nginx/sites-available/paoshan-http.conf /etc/nginx/sites-enabled/paoshan.conf
nginx -t && systemctl reload nginx

echo "==> 5/6 申请证书（Let's Encrypt）"
apt-get install -y certbot
if [ -n "$EMAIL" ]; then
  certbot certonly --webroot -w /var/www/html -d "$DOMAIN" --email "$EMAIL" -n --agree-tos || true
else
  certbot certonly --webroot -w /var/www/html -d "$DOMAIN" -n --agree-tos --register-unsafely-without-email || true
fi

if [ -f "/etc/letsencrypt/live/$DOMAIN/fullchain.pem" ]; then
  ln -sf /etc/nginx/sites-available/paoshan.conf /etc/nginx/sites-enabled/paoshan.conf
  nginx -t && systemctl reload nginx
  echo "==> 6/6 完成：https://$DOMAIN/"
else
  echo "!! 证书没签下来：检查域名是否解析到本机、80 端口是否放通（腾讯云安全组）"
  echo "   先用 http://$DOMAIN 调试也可以"
fi

echo "数据文件：$APP_DIR/data/db.json （建议定期备份）"
