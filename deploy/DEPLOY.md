# 弯心 APEX · 部署到腾讯云（公网共享版）

目标：把 `/opt/paoshan` 跑成常驻服务，用 `https://你的域名/` 访问，这样手机浏览器才会给定位权限，朋友也能打开你的分享链接一起上榜。

---

## 一、为什么一定要 HTTPS

浏览器只在**安全上下文**里给 GPS 定位：`https://`、`localhost`、`127.0.0.1` 三者之一。

- `http://公网IP` → 页面能开，但定位永远失败（一直「定位中」）
- `https://域名` → 正常

所以公网部署必须有域名 + 证书。腾讯云可以申请免费 SSL 证书，或者用脚本里的 Let's Encrypt（自动，90 天续期由 certbot 定时任务负责）。

> 大陆地域的服务器：域名解析到大陆 IP 后，**必须完成 ICP 备案**才能通过 80/443 访问（腾讯云会拦未备案域名）。
> 没备案的话有两个办法：① 服务器买**香港/新加坡**地域（不需要备案）；② 先只用 IP:8126 调试（没有定位，只能看界面）。

---

## 二、部署前需要的四样东西

| 项目 | 说明 |
| --- | --- |
| 服务器公网 IP | 腾讯云控制台「实例」里看到的公网 IP |
| SSH 登录方式 | 用户名（Ubuntu 镜像一般是 `ubuntu`，CentOS 是 `root`）、端口（默认 22）、密码或密钥文件 |
| 域名 | 已解析到上面的 IP（A 记录）；以及是否已备案 |
| 安全组 | 放通 **80、443**（22 用于登录） |

---

## 三、部署步骤（我可以远程做完）

```bash
# 1. 本地打包（排除 data 与 node_modules）
tar czf paoshan.tgz -C /root/workspace/paoshan .

# 2. 传到服务器
scp -P 22 paoshan.tgz 用户名@IP:/opt/paoshan.tgz
ssh -p 22 用户名@IP "mkdir -p /opt/paoshan && tar xzf /opt/paoshan.tgz -C /opt/paoshan"

# 3. 一键部署（自动装 Node、systemd、nginx、证书）
ssh -p 22 用户名@IP "sudo bash /opt/paoshan/deploy/deploy.sh 你的域名 你的邮箱"
```

脚本做的事：

1. 装 Node 20（没有的话）、nginx、rsync
2. 建 `/opt/paoshan/data`（权限 700）
3. 注册 `paoshan.service` 并启动，检查 `/api/health`
4. 写 nginx 反代（HTTP 跳 HTTPS、gzip、2MB 请求上限）
5. certbot 签发证书，签成功后切到 443 配置

部署完访问 `https://你的域名/`，手机 Chrome 打开会问定位权限 → 允许 → 能跑。

---

## 四、常用运维命令

```bash
systemctl status paoshan        # 服务状态
journalctl -u paoshan -f        # 看日志
systemctl restart paoshan       # 改完代码重启

# 备份数据（账号/赛道/成绩都在这个文件里）
cp /opt/paoshan/data/db.json /opt/paoshan/data/db-$(date +%F).json

# 每天 4 点自动备份，只留 14 天
echo '10 4 * * * cp /opt/paoshan/data/db.json /opt/paoshan/data/backup-$(date +\%F).json; find /opt/paoshan/data -name "backup-*.json" -mtime +14 -delete' | crontab -
```

---

## 五、更新版本

本地改动后：

```bash
tar czf paoshan.tgz -C /root/workspace/paoshan .
scp paoshan.tgz 用户@IP:/tmp/
ssh 用户@IP "sudo tar xzf /tmp/paoshan.tgz -C /opt/paoshan && sudo systemctl restart paoshan"
```

`data/` 不在压缩包里，不会被覆盖，账号和成绩都保留。

---

## 六、安全说明

- 服务只监听 `127.0.0.1:8126`，只有 nginx 能访问，公网打不开这个端口
- 密码 scrypt 加盐哈希，数据库里没有明文
- 登录/注册接口限流：每 IP 每分钟 12 次；其他写接口 90 次
- Token 存浏览器 localStorage，服务端保留最近 200 个
- 建议再开一次腾讯云的「主机安全」和系统自动安全更新
