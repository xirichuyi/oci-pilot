# OCI Pilot 🚀

**甲骨文云（Oracle Cloud Infrastructure）全功能 API 控制面板、智能抢机引擎与 CLI 工具**

基于 **Rust（Axum + Tokio + Reqwest + 纯 Rust RSA-SHA256 签名）** 与 **React 19（Vite + TypeScript + Tailwind CSS）** 构建，单二进制后端 + 现代暗色 Web UI，零 Python/OCI-CLI 外部依赖。

---

## 核心功能

- **多账号统一管理**：支持同时导入多个甲骨文租户（美西、法兰克福、首尔、东京、新加坡等），直接粘贴 `~/.oci/config` 与私钥 PEM。
- **自动抢机引擎（Grabber）**：
  - 支持 ARM（`VM.Standard.A1.Flex`：1C6G / 2C12G / 4C24G）与 AMD（`VM.Standard.E2.1.Micro`）。
  - 自动发现并轮询全部可用域（AD）、智能防 `429 TooManyRequests` 退避、支持自定义 SSH 公钥与 Cloud-init 开机脚本。
  - 抢机成功后自动获取公网 IP 并通过 **Telegram / Webhook** 推送通知。
- **实例一键运维**：
  - 一键 **更换公网 IP**（自动释放旧临时 IP 并重新分配新 IP）。
  - 一键 **在线升降配**（Flex 机型调整 OCPU 核数与内存大小）。
  - 一键开机、关机、重启、删机、复制 SSH 连接命令。
- **网络与安全组**：
  - 一键 **放通安全列表全部端口**（`0.0.0.0/0` 入站/出站）。
  - 一键放行指定 TCP / UDP 端口规则。
  - 新账号一键初始化默认网络栈（VCN + 互联网网关 + 路由表 + 全放通公网子网）。
- **探活与免费额度审计**：
  - 一键 **全账号探活**（检测 API 密钥有效性、封号/限流状态与响应延迟）。
  - **Always Free 免费额度审计**（ARM OCPU / 内存、AMD Micro、200GB 引导卷使用率、未挂载孤立卷告警）。
- **存储与备份**：
  - 引导卷在线扩容、一键增量快照备份、一键清理未挂载孤立引导卷。

---

## 快速开始

### 1. 构建前端与后端

```bash
# 构建 React 前端
cd web && npm install && npm run build && cd ..

# 编译 Rust 后端 + CLI
cargo build --release
```

### 2. 启动 Web 控制面板 + API 服务

```bash
./target/release/oci-pilot serve --host 0.0.0.0 --port 8088
```

浏览器打开 `http://<你的服务器IP>:8088`，在「账号与通知」页面粘贴你的 OCI 配置与私钥即可开始使用。

### 3. CLI 命令行用法

```bash
# 导入账号
oci-pilot add-account --name frankfurt --config-file ~/.oci/config --key-file ~/.oci/oci_api_key.pem

# 全账号探活
oci-pilot health

# 查看免费额度使用情况
oci-pilot audit --account frankfurt

# 查看实例与公网 IP
oci-pilot instances --account frankfurt

# 一键换公网 IP
oci-pilot change-ip --account frankfurt --instance <INSTANCE_OCID>

# 一键升降配（2C12G -> 4C24G）
oci-pilot resize --account frankfurt --instance <INSTANCE_OCID> --ocpus 4 --memory 24

# 一键放通安全组全部端口
oci-pilot open-ports --account frankfurt --security-list <SECURITY_LIST_OCID>

# 命令行启动 2C12G 抢机
oci-pilot grab --account frankfurt --ocpus 2 --memory 12 --disk 50 --interval 40
```

---

## 安全说明

- 运行时账号配置和私钥仅保存在本地 `data/config.json`（文件权限自动设为 `0600`），并已在 `.gitignore` 中排除，**切勿将私钥或 `data/` 目录提交至公开仓库**。
- 如果部署在公网服务器，建议配合反向代理（Caddy / Nginx）开启 HTTPS 与 Basic Auth 或通过 SSH 隧道访问。

## License

MIT
