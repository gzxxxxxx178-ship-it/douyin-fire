# 开发指南

使用 Windows x64、Node.js 24、Microsoft Edge 和 PowerShell 7。在项目根目录执行以下命令。

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm test
& '.\启动拾火.cmd' --smoke
npm start
```

测试时不要启动真实用户任务。调度测试注入时钟和临时文件夹。界面测试用独立无头 Edge 拦截网络，抖音聊天页由 tests/chat.html 响应。管理页操作通过真实按钮触发，截图在 test-results 下。冒烟检查使用临时目录且关闭调度。`npm start` 才会读取用户保存的计划。

## 便携版

使用官方 Node.js Windows x64 发行目录，node.exe 旁需有 LICENSE。执行以下命令创建便携包。打包脚本只复制程序、文档、测试、Node.js 和锁定的 Playwright Core。它会从解压副本执行启动脚本的冒烟检查。

```powershell
pwsh -NoProfile -File scripts/package.ps1
```

产物为 dist/Shihuo-win-x64.zip。程序无安装程序或自动更新。替换版本前先退出并备份本机配置，不要把数据目录放入分发包。

## 维护

网页改版时先对照 src/chat.js 的 inspect，检查会话、编辑器、消息时间及方向。同步调整模拟样本并回归，不能在标识缺失时退回到只按昵称发送。还需在允许的测试环境核对真实页面。详见 [架构](../design/architecture.md) 和 [验收记录](roadmap.md)。
