# 拾火 v0.10.0 · Ubuntu 单账号轻量版

适用 Ubuntu 22.04 x86_64、systemd。需要 sudo、可访问软件源和抖音网页的网络，以及支持 Chromium 用户命名空间沙箱的主机。其他架构、容器内禁用沙箱或无 systemd 的环境未验证。服务仅管理一个账号，不提供公开管理端口。

## 安装

先运行 `uname -m`、`free -h`、`df -h /`，检查架构、可用内存和剩余空间。建议至少留出 3 GiB 磁盘用于安装和缓存。1 GiB 是紧张配置，已有其他服务时先核对空闲资源。安装过程需联网下载 Node、锁定的依赖、字体、Chromium Headless Shell 和系统库。不要把 Windows 数据目录上传到服务器。

从 [发布页](https://github.com/gzxxxxxx178-ship-it/douyin-fire/releases/tag/v0.10.0) 下载 Linux 安装包，或在服务器上运行下面的命令。比对 SHA-256 与发布页后再解压安装。

```bash
curl -fLO https://github.com/gzxxxxxx178-ship-it/douyin-fire/releases/download/v0.10.0/Shihuo-linux-x64.tar.gz
sha256sum Shihuo-linux-x64.tar.gz
tar xzf Shihuo-linux-x64.tar.gz
cd Shihuo
sudo bash server/install.sh
sudo systemctl status shihuo --no-pager
```

安装使用专用 shihuo 系统账号，在 /opt/shihuo 下安装独立 Node 和浏览器。安装器会使用 apt 安装依赖，不替换全局 Node。服务开机自启，异常退出后自动重启。仅在自己的私密终端执行 `sudo cat /var/lib/shihuo/admin.key` 查看随机管理员密码，勿发送给他人。

## 从电脑或手机访问

在自己电脑打开终端，用真实 SSH 用户名和主机替换 USER 和 HOST。

```bash
ssh -N -L 127.0.0.1:17860:127.0.0.1:17860 USER@HOST
```

保持隧道窗口打开，用浏览器访问 [本机管理页](http://127.0.0.1:17860/)，用户名为 **admin**，密码为上面的随机值。地址、端口和主机名需完全一致。手机使用支持本地端口转发的 SSH 客户端，设置相同映射。仅在自己的设备上使用，建议用隐私窗口并在用完后关闭所有隐私窗口和隧道。后台使用 HTTP Basic，必须经 SSH 或服务器本机访问，勿对公网转发此端口。关闭管理页、断开 SSH 或关掉个人电脑后，服务器继续运行。

## 首次登录及迁移

1. 在管理页选择 **扫码与好友**，用抖音扫描服务器登录画面，手机确认。画面可能包含私信，仅在请求时传输，不自动录像或保存截图。若页面尚未加载，点 **刷新画面**。扫码最长约两分钟，此时定时任务暂缓。仅支持网站提供的扫码流程，额外验证、网页改版或地区限制可能导致登录失败。
2. 点 **验证并列出好友**。至少需要两位不同好友的最近单聊来推断本人编号，网页识别并非官方认证。验证后绑定唯一账号，后续身份不一致会阻止发送。可选一位好友添加计划，或关闭窗口导入计划。验证成功后浏览器即释放，登录资料在服务器保留。
3. 从 Windows 版 **配置迁移** 导出目标账号的计划。先停止本机该账号的调度，关闭可能执行相同任务的其他实例，再在服务器导入。仅迁移计划，不迁移登录、日志、历史统计和当日锁。新导入项默认暂停、当天锁定，核对后试运行并启动。两个实例之间不共享防重锁。
4. 登录失效时用原账号重新扫码，回到主页点 **验证登录并恢复**。恢复时请让最近列表包含一位原计划好友。页面报错时检查服务日志和网络。只有收到同意且符合平台规则才可使用，网页回显不保证送达或续火。

## 内存与流量

- 无到期任务时不启动 Chromium。服务每 15 秒检查一次，同一轮串行处理并共用一个进程组。每项重新核对网页和会话，结束后关闭浏览器。管理页可见时定期刷新。
- systemd 配额为一个 CPU 的时间，内存高水位 600 MiB，硬上限 760 MiB。Node 老生代上限 128 MiB。内存紧张时仍可能出现进程被终止。建议将计划集中，先用少量模拟任务测试。不要直接套用固定的月流量估算。
- 默认过滤常见音视频、字体文件后缀，保留界面图片及样式，扫码期间不做过滤。浏览器磁盘缓存目标 64 MiB，媒体缓存目标 1 MiB，用户资料总大小没有硬上限。网页资源变化可能影响过滤效果。
- 今日和本月流量按北京时间统计浏览器页面的 HTTP 响应传输量和 WebSocket 载荷，包含扫码页。未计完整请求上行、系统安装、浏览器其他进程或 SSH 管理流量，异常退出可能丢失最后一轮计数。以主机商账单为准。只保存最近 32 天的计数，默认 1024 MiB 提示，不会自动停止调度。
- 可编辑 /etc/default/shihuo，每行一个选项，设置 `SHIHUO_LIMIT_MIB=512` 修改预警值或 `SHIHUO_FILTER=off` 关闭资源过滤，再重启服务。不提供外部推送。管理页和本地日志显示异常。

## 运维与回退

```bash
sudo systemctl show shihuo -p MemoryCurrent -p MemoryMax -p NRestarts
sudo journalctl -u shihuo -n 30 --no-pager
sudo du -sh /opt/shihuo /var/lib/shihuo
sudo systemctl restart shihuo
sudo systemctl disable --now shihuo
```

最后一条会停止并取消开机自启。重新启用用 `sudo systemctl enable --now shihuo`。重置管理密码时，先停止服务，将 admin.key 移至仅管理员可读的安全位置，再启动服务生成新密钥。

/var/lib/shihuo 保存专用 Chromium 登录、账号身份、明文计划、日志、快照、统计、流量和管理密码。勿公开或提交。升级前在空闲时停止服务并私下备份整个目录，再从全新解压目录运行安装脚本。成功升级后 /opt/shihuo/previous 指向上一版。回退时停止服务，用上一版安装包重新安装，核对配置兼容性和当日锁后再启用。旧版本目录会保留，请检查磁盘空间。不要在当天直接用旧备份覆盖执行记录。
