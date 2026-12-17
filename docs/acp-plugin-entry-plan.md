# ACP 插件入口实施记录

唯一的编辑器入口为 `pi --mode rpc --acp`；安装和配置见 [ACP 指南](acp.md)。不发布独立 bin。旧配置必须改用 Pi 命令。

`extensions/acp.ts` 在包内最先注册；只有首次 RPC 会话启动且显式设置 `--acp` 时才接管 stdio。插件从自身位置解析内部服务 `dist/acp/server.mjs`，等待子进程退出，避免 Pi 的 RPC 读取器争用 stdin。握手失败不会退回 Pi RPC。若其他扩展更早向 stdout 写入 Pi 帧，应停用冲突扩展。

服务处理协议、EOF 和会话清理；私有 IPC 通道在宿主退出或收到终止信号时关闭。内层会话 Pi 使用自己的管道和普通扩展配置，不继承 `--acp`。标准 terminal auth 会向原命令追加参数，因此不广告该方式；支持 Zed 元数据的客户端可直接启动交互 Pi。

根包从 `src/acp/` 和 `src/pi-rpc/` 构建随包服务和相邻的 MCP bootstrap。用 `npm run build:acp-assets` 更新产物，发布前运行 `npm run check:acp-assets` 检查字节、Git 跟踪和 npm 打包清单。

Linux / Node 版 Pi 1.10.0 的本地回环覆盖 v1/v2，会话生命周期和退出边界见 `tests/acp/`。正式标签安装、原生 Windows 及真实编辑器登录仍待发布验收。
