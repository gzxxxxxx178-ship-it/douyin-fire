# 开发指南

使用 Windows x64、Node.js 24、Microsoft Edge、.NET Framework 4.x 和 PowerShell 7.4 或以上版本。在项目根目录执行以下命令。

```powershell
npm ci --ignore-scripts --no-audit --no-fund
npm test
& '.\scripts\build-tray.cmd'
pwsh -NoProfile -STA -File tests/tray.ps1
& '.\启动拾火.cmd' --smoke
```

测试时不要启动真实用户任务。调度测试注入时钟和临时文件夹。界面测试用独立无头 Edge 拦截网络，抖音聊天页由 tests/chat.html 响应。管理页操作通过真实按钮触发，截图在 test-results 下。冒烟检查使用临时目录且关闭调度。

托盘启动器由 Windows 自带的 Framework64 编译器构建。修改 `scripts/Tray.cs` 或 `scripts/LoginStartup.cs` 后先退出旧实例，再执行构建命令。托盘测试使用临时 LOCALAPPDATA 和临时快捷方式目录，检查启停、切换路径、冲突保护、隐藏命令行、重复启动和退出。普通启动器和待机启动器共用代码，通过文件名区分模式，请保留原文件名。

管理页测试注入自启动设置，避免改动实际登录项。待机测试用固定的北京时间和模拟页面覆盖晚开机、临时断网、已聊跳过、重启去重与跨日场景。不要用实际 Windows 启动文件夹作为自动化测试目录。

只改发送时间的回归可运行 `node --test tests/resilience.test.js tests/recovery-ui.test.js`。测试使用临时目录、固定时钟及拦截网络请求的无头 Edge。先验证保存、取消、表单过期、暂停及当日锁，再让管理页定时器实际触发，在待机下核对另一项已聊计划。重复进入待机应无多余输入和发送。发布前仍需运行完整的 `npm test`。

正式使用时打开 `Shihuo.exe` 或 `Shihuo-Standby.exe`。开发调试仍可用 `npm start` 或 `node src/main.js --standby`，这两个命令会保留终端。以上入口都会读取本机计划，可能触发当天到期的真实任务。不要用正式入口做回归。

## 验证迁移、统计和主题

运行 `node --test tests/management.test.js`。用临时目录验证计划导出和确认导入，覆盖旧配置、备份、无效文件、重复会话、取消、过期预览及当日保护。用固定时钟覆盖 52 天、日志截断、重启计数和锁后中断。在隔离 Edge 内切换系统主题、强制主题、重新打开浏览器并检查窄屏。不要将用户导出的 JSON 用作测试样本。

## 验证计划管理

运行 `node --test tests/resilience.test.js tests/recovery-ui.test.js`。固定时钟下检查顺序循环、随机不连选、补发预览、重启和备份恢复。批量改时检查同名、筛选、取消、重复编号、失效预览和单次提交。无头管理页还检查异常处理入口、时间轴排序、跨日和窄屏。使用 `node scripts/demo.js` 刷新匿名示例。

## 验证连续调度和发送前保护

在临时目录运行测试用例的命令为 `node --test tests/ui.test.js tests/resilience.test.js tests/recovery-ui.test.js`。聊天样本覆盖秒级时间、零值、未来时间和输入后新增图片。模拟 200 项同时间计划，核对执行顺序、每项两次主配置写入、快照轮换和重启去重。使用固定时钟模拟接近整分钟时断网和非整分钟重试，验证暂停、退出和跨日。压力测试使用模拟处理器，耗时不能用于预测真实聊天速度。

## 验证托盘长提示

执行 `node --test tests/progress.test.js` 检查模拟计数、两列排版和下次时间。编译后运行默认的 `tests/tray.ps1`，核对 60 个字符的正文加短标题和换行能完整写入 `NotifyIcon.Text`，超长输入保留上一次有效提示。默认测试无需移动鼠标。验证排版时可在隐藏窗口中使用 Windows XAML ToolTip 离屏渲染两种标题，检查最后一行和列间距。实际桌面外观还受系统版本和缩放比例影响。

## 验证后台恢复与提醒

默认 `tests/tray.ps1` 在隔离目录中调用托盘菜单处理程序，检查暂停、仅恢复统一暂停项、匿名异常菜单和心跳超时恢复。完整超时测试运行 `pwsh -NoProfile -STA -File tests/watchdog.ps1`，在临时副本中阻塞首次启动的调度进程，等待约两分钟后恢复，再检查真实心跳和正常退出。两项检查都无需移动系统鼠标。

`node --test tests/resilience.test.js tests/recovery-ui.test.js` 使用临时配置和模拟聊天页，覆盖断网退避、重连、登录失效、错误账号、遗漏名单、取消和去重、待核对、配置损坏恢复和不同宽度下的进度条。不要为验证故障切断真实电脑网络。

在 Windows 交互桌面运行 `pwsh -NoProfile -STA -File tests/tray.ps1 -InteractiveCheck`。测试在临时目录内启动托盘类，终止它创建的调度子进程，等待新的进程进入待机。检查通知分发与限频，再发出一条测试通知，打开独立 Edge 并关闭窗口，验证回到待机以及主动退出。测试不会使用个人资料或更改实际启动项。系统通知是否展示取决于 Windows 设置。

用 `npm test` 验证关窗后定时执行、未登录的模拟页、失败补发、待核对锁与旧记录兼容。版本检查通过模拟响应覆盖网络失败、缓存和无效版本。更新查询与好友配置分别存储，发布时同步 package.json、锁文件、管理页和两个启动器的版本。

## 验证 Alt+Tab

运行 `node --test tests/standby.test.js` 检查拾火专用 Edge 的启动参数和待机关闭流程。无头测试无法验证 Windows 的实际卡片。复测时在原本就显示标签页的 Windows 环境使用两个临时配置目录。用不带拾火参数的 Edge 打开三个有不同标题的本地标签页，确认 Alt+Tab 可逐个切换。另用 `start(dir,{schedule:false,allowStandby:true})` 启动管理页，再用返回的 `context.newPage()` 添加三个不同标题的模拟页。检查拾火只占一张卡片，普通 Edge 标签页仍可切换。点击省内存待机并确认，检查拾火卡片全部消失。重复两次，结束后清理临时目录。

## 内存测量

在含 v0.5.1 历史的 Git 源码目录中运行 `pwsh -NoProfile -File scripts/measure-tray.ps1 -Rounds 7 -WarmupSeconds 20`。脚本从该提交和当前源码分别编译托盘，使用相同的测试入口自动退出。每轮交替先后启动，使用隔离目录、相同的未来计划、快照和更新缓存。等待 20 秒覆盖新版首次心跳，再以 400 毫秒间隔采样 5 次，比较托盘和 Node.js 合计私有内存、工作集的中位数。此测试只测空闲待机，不能用于估算浏览器运行中的峰值。

用 `node --test tests/progress.test.js` 验证跨日更新、异常优先级和旧版记录兼容。用 `tests/tray.ps1` 验证真实通知区域图标、中文摘要、进程恢复后重新读取统计，以及四种火焰图标像素的差异。

```powershell
node scripts/measure.js
node scripts/demo.js
```

第一条命令用 固定的模拟计划、模拟日志和临时配置目录，依次测量直接待机、无头管理页和从面板进入待机。每个阶段等待 3.5 秒，以 PowerShell 查询 Node 进程和它启动的 Edge 子进程，连续采样 3 次。输出按私有内存排序的中间一次，附带工作集和 Edge 进程数。管理页还统计采样期间通过本地桥接函数返回的调用次数和 JSON 字节数。数字不含测量工具、终端或个人浏览器。低内存待机数据只代表没有到期任务的时段。

第二条命令生成浅色和深色截图 `docs/panel.png`、`docs/dark.png` 及 test-results 中的统计示例。它只使用内置的模拟好友和临时资料目录，关闭定时调度。

## 便携版

使用官方 Node.js Windows x64 发行目录，node.exe 旁需有 LICENSE。执行以下命令创建便携包。打包脚本在临时目录编译两个启动器，并将程序、文档、测试、Node.js 和锁定的 Playwright Core 一起打包。它会从解压副本执行管理页和托盘的冒烟检查。

```powershell
pwsh -NoProfile -File scripts/package.ps1
```

产物为 dist/Shihuo-win-x64.zip。应用文件按 `scripts/package.ps1` 中的清单复制，增加源码或测试文件时同步清单。只有通过解压后的冒烟检查才替换原便携包。程序会自动检查新版，安装仍需手动进行。替换版本前从托盘退出并备份本机配置，不要把数据目录放入分发包。

## 维护

网页改版时先对照 src/chat.js 的 inspect，检查会话、编辑器、消息时间及方向。同步调整模拟样本并回归，不能在标识缺失时退回到只按昵称发送。还需在允许的测试环境核对真实页面。详见 [架构](../design/architecture.md) 和 [验收记录](roadmap.md)。

## 多账号回归

运行 `node --test tests/accounts.test.js`。临时目录模拟旧版单账号、独立的 Edge 存储、用户切换、重复绑定、身份变化、串行后台、暂停、异常恢复、配置迁移和重启去重。用模拟处理器检查并发上限，记录调度前后 JS 堆用量差值。差值受垃圾回收影响，不含浏览器进程，不能用作整机内存估算。所有清除测试仅可使用临时目录。

## Linux 单账号服务

用 `node --test tests/server.test.js` 检查服务端查重。模拟短视口下旧消息未渲染，增高后分别显示己方消息、补齐日期边界、替换首屏、始终缺失旧记录，或编辑时移除首屏记录。核对输入与发送事件、视口高度上限、定时与重启去重，不使用个人浏览器资料。

见 [安装和资源配置](../server/README.md)。本地用 `node --test tests/server.test.js`，测试只使用临时浏览器资料、固定模拟 HTML 和本机 HTTP。Windows 使用独立无头 Edge，Linux 使用 Playwright Chromium。执行 `bash server/package.sh` 从 HEAD 的文件白名单生成安装包。解压后安装依赖并运行 `node server/smoke.js` 检查回环认证和空白页启动。Ubuntu 工作流在一次性虚拟机安装、升级、终止并恢复服务，再以服务的 CPU 和内存限制执行模拟测试。不要在生产机上运行故障注入。
