# sillytavern-agy-acp-remote

适配远程 VPS 独立部署版 `sillytavern-agy-acp` 的 SillyTavern 前端额度与控制台扩展（基于 [isomerpoi/sillytavern-agy-acp](https://github.com/isomerpoi/sillytavern-agy-acp) 改造）。

## 特性
- **零密钥安全设计**：仓库不包含任何域名或 API 密钥；远程地址与 Bearer 密钥在酒馆扩展面板填写，仅保存在本地酒馆设置中，更新扩展不会覆盖配置。
- **自动适配浅色 / 深色主题**：读取当前酒馆主题色与明暗度，自动切换浅色柔和风格或深色风格，并针对手机窄屏优化为单行轻量额度条。
- **实时官方额度与会话控制**：支持 0 Token 刷新 5h / 周剩余额度、查看缓存命中率、手动重置会话及热调桥接参数。

## 安装方法（SillyTavern 一键安装）
1. 在 SillyTavern 点击顶部 **「扩展」→「安装扩展」**，粘贴本仓库链接：
   ```text
   https://github.com/sonouemuimi/sillytavern-agy-acp-remote
   ```
2. 刷新页面，展开 **「扩展 → AGY ACP 额度与控制台 (远程)」**。
3. 在顶部 **「远程服务连接」** 中填入你自己的远程反代域名与 Bearer API 密钥，点击 **「保存并连接」** 即可。

## License
MIT (adapted from `isomerpoi/sillytavern-agy-acp`)
