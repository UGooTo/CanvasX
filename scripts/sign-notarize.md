# macOS 签名与公证 / Windows 代码签名

> 目标：用户双击打开不出现「已损坏，无法打开」，也不出现「无法验证开发者」。
> 这不是可选项 —— 未签名 + 未公证的 `.dmg` 在 macOS 上等于发不出去。

---

## 0. 前置材料清单（缺一项都做不下去）

| 材料 | 从哪里拿 | 说明 |
|---|---|---|
| Apple Developer Program 会员 | developer.apple.com | 个人/公司 99 USD/年，**必须**，免费账号拿不到 Developer ID |
| **Developer ID Application** 证书 | 钥匙串访问 → 证书助理 → 从证书颁发机构请求证书，再到 developer.apple.com 生成并下载 | 注意**不是** "Apple Development"、也**不是** "Mac Installer Distribution"；只有 Developer ID Application 能分发到非 App Store |
| Team ID | developer.apple.com → Membership | 10 位，如 `A1B2C3D4E5` |
| App 专用密码 | appleid.apple.com → 登录与安全 → App 专用密码 | 形如 `abcd-efgh-ijkl-mnop`；**不要用你的 Apple ID 登录密码** |
| 证书私钥导出的 `.p12` | 钥匙串里选中证书（含私钥）→ 导出 | 给 CI 用，转 base64 存 Secret |

> 我们没有开 App Sandbox（不上架 App Store），所以**不需要** provisioning profile，也不需要 `embedded.provisionprofile`。这是本地分发最省事的一条路。

---

## 1. 先解决一件事：随包的 Python 必须是「可重定位」的

CanvasX 的 sidecar 是打进包里的 Python（`runtime/python/`）。macOS 上这一步有两个坑：

1. **python.org 的 Framework 安装不可重定位**。`bin/python3` 是符号链接指向 `Python.app`，启动后 `sys.prefix` 会算回 `/Library/Frameworks/Python.framework/...`，拷到 `.app` 里后会去宿主机找库 → 换台机器就崩。CI 里从 `setup-python` 的 toolcache 拷出来就是这个情况。
2. **hardened runtime 下 Python 加载 `.so` 会被拦**。必须在 entitlements 里放行（见第 3 节）。

**推荐做法**：macOS 的 CI 改用 **python-build-standalone**（astral-sh 出的可重定位构建），不要拷 toolcache：

```bash
# CI 里替换掉 setup-python + copytree 那两步
curl -fsSL -o /tmp/py.tar.gz \
  "https://github.com/astral-sh/python-build-standalone/releases/download/20251201/cpython-3.13.9+20251201-aarch64-apple-darwin-install_only.tar.gz"
mkdir -p apps/desktop/src-tauri/runtime/python
tar -xzf /tmp/py.tar.gz -C apps/desktop/src-tauri/runtime/python --strip-components=1
apps/desktop/src-tauri/runtime/python/bin/python3 -c "import sys; print(sys.prefix)"   # 必须落在这个目录里
apps/desktop/src-tauri/runtime/python/bin/python3 -m pip install -r apps/sidecar/requirements.txt
```

> Windows 侧不受影响：官方 Windows 安装包本身就是可重定位的（我们本地已验证：拷到 `runtime/python` 后用 `pythonw.exe` 起 sidecar，`/api/health` 返回 200）。

---

## 2. 签名顺序：由内向外，别用 `--deep`

`--deep` 已被 Apple 标记为不推荐（它不保证签嵌套的第三方二进制，还容易漏）。正确顺序是**先把所有嵌套可执行文件/动态库签完，再签 `.app`**。

```bash
APP="apps/desktop/src-tauri/target/release/bundle/macos/CanvasX.app"
IDENTITY="Developer ID Application: DingYuChun (TEAMID)"
ENT="apps/desktop/src-tauri/entitlements.plist"

# 2.1 先把随包 Python 里的动态库和可执行文件逐个签掉
find "$APP/Contents/Resources/runtime/python" -type f \
  \( -name "*.so" -o -name "*.dylib" -o -perm -u+x \) -print0 \
  | xargs -0 -I{} codesign --force --options runtime --timestamp --sign "$IDENTITY" "{}"

# 2.2 sidecar 的可执行入口单独签（关键：它要带 entitlements）
codesign --force --options runtime --timestamp --sign "$IDENTITY" \
  --entitlements "$ENT" "$APP/Contents/Resources/runtime/python/bin/python3"

# 2.3 最后签 App 本体
codesign --force --options runtime --timestamp --sign "$IDENTITY" \
  --entitlements "$ENT" "$APP"
```

验收：

```bash
codesign --verify --deep --strict --verbose=2 "$APP"     # 期望：valid on disk / satisfies its Designated Requirement
codesign -dv --verbose=4 "$APP"                          # 看 Authority / TeamIdentifier / flags=0x10000(runtime)
spctl -a -vvv -t exec "$APP"                             # 期望：accepted / source=Developer ID
```

> 用 `npm --prefix apps/desktop run build` 时，Tauri 会读环境变量 `APPLE_SIGNING_IDENTITY` 自动签主包，但**不会**替你逐个签 `runtime/python` 里的 `.so`。所以第 2.1 步必须自己补，否则公证会报 `The binary is not signed with a valid Developer ID certificate`。

---

## 3. entitlements 为什么必须这么写

`apps/desktop/src-tauri/entitlements.plist`（已加入仓库，`tauri.conf.json` 的 `bundle.macOS.entitlements` 已指向它）：

| 键 | 为什么需要 |
|---|---|
| `com.apple.security.cs.allow-jit` | Python 与部分扩展模块需要可执行内存 |
| `com.apple.security.cs.allow-unsigned-executable-memory` | 同上，覆盖 JIT 之外的动态生成代码 |
| `com.apple.security.cs.disable-library-validation` | **最关键的一条**：随包 `.so`/`.dylib` 的签名身份与主程序不同，不放行就会被 `Code Signature Invalid` 杀掉 |
| `com.apple.security.network.client` | sidecar 要访问 `auth.ugooto.cn` / `api.ugooto-ai.com` |
| `com.apple.security.network.server` | sidecar 要在 `127.0.0.1:8787` 监听（仅本机） |

**不要**加 `com.apple.security.app-sandbox` —— 加了就走 App Store 沙盒规则，本地分发会多出一堆受限路径问题。

签名后自检：

```bash
codesign -d --entitlements :- "$APP" | plutil -p -    # 确认 5 个键都在
```

---

## 4. 公证（notarization）

```bash
# 4.1 把凭证存进钥匙串（只需做一次，密码是「App 专用密码」）
xcrun notarytool store-credentials "CanvasX-NC" \
  --apple-id "you@example.com" \
  --team-id "TEAMID" \
  --password "abcd-efgh-ijkl-mnop"

# 4.2 打包成 zip（ditto 才能保留资源分支与符号链接，别用 zip 命令）
ditto -c -k --keepParent "$APP" CanvasX.zip

# 4.3 提交并等待结果（--wait 会阻塞到出结果，通常 1–5 分钟）
xcrun notarytool submit CanvasX.zip --keychain-profile "CanvasX-NC" --wait

# 4.4 通过后把票据「装订」进 app，这样离线也能通过 Gatekeeper
xcrun stapler staple "$APP"
xcrun stapler validate "$APP"
```

拿到 `status: Accepted` 才继续。如果是 `Invalid`，立刻查明细：

```bash
xcrun notarytool log <submission-id> --keychain-profile "CanvasX-NC"
```

**最常见 3 条 Invalid 原因**

| 报错 | 原因 | 处理 |
|---|---|---|
| `The binary is not signed with a valid Developer ID certificate` | `runtime/python` 里的 `.so` 没签 | 回第 2.1 步 |
| `The executable does not have the hardened runtime enabled` | 漏了 `--options runtime` | 重签时补上 |
| `The signature of the binary is invalid` | 签完之后又改了包内文件（比如改配置/删日志） | 顺序错了：**先改内容，再签名，永不逆序** |

---

## 5. 出 `.dmg` 并给 dmg 也签 + 公证

Tauri 打包时 `targets: all` 会自动生成 `.dmg`。但 dmg 本身也是一层壳，**需要单独签、单独公证、单独 staple**：

```bash
DMG="apps/desktop/src-tauri/target/release/bundle/dmg/CanvasX_0.1.0_aarch64.dmg"
codesign --force --timestamp --sign "$IDENTITY" "$DMG"
xcrun notarytool submit "$DMG" --keychain-profile "CanvasX-NC" --wait
xcrun stapler staple "$DMG"
spctl -a -vvv -t install "$DMG"     # 期望：accepted
```

> `.app` 与 `.dmg` 是**两次独立公证**。只公证 app 不公证 dmg，用户下 dmg 时仍会被拦。

---

## 6. CI 里怎么配（GitHub Secrets）

`.github/workflows/release.yml` 已预留全部变量名，只需在仓库 **Settings → Secrets and variables → Actions** 里填：

| Secret | 值怎么来 |
|---|---|
| `APPLE_CERTIFICATE` | `base64 -i Certificates.p12 \| pbcopy` 的结果（整段 base64） |
| `APPLE_CERTIFICATE_PASSWORD` | 导出 p12 时设的密码 |
| `APPLE_SIGNING_IDENTITY` | `Developer ID Application: DingYuChun (TEAMID)`，**逐字一致** |
| `APPLE_ID` | Apple ID 邮箱 |
| `APPLE_PASSWORD` | App 专用密码（不是登录密码） |
| `APPLE_TEAM_ID` | 10 位 Team ID |

填齐后，`tauri-action` 会自动：导入 p12 到临时钥匙串 → 签名 → 公证 → staple。**未填则不报错，只产出未签名内测包**（当前就是这个状态，适合先自己要一份验证）。

---

## 7. Windows 侧代码签名（顺带）

```powershell
signtool sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 `
  /f "cert.pfx" /p "证书密码" `
  "apps\desktop\src-tauri\target\release\bundle\nsis\CanvasX_0.1.0_x64-setup.exe"
```

- 未签名 → 用户看到 SmartScreen「Windows 已保护你的电脑」，需点「更多信息 → 仍要运行」。
- OV 证书也要累积信誉；**EV 证书**（硬件 USB Key 或云签名）才能立刻消除警告。
- 证书与密码只走 CI Secrets，绝不入库（`.gitignore` 已屏蔽 `*.pfx` `*.p12` `*.pem` `*.key`）。

---

## 8. 一句话流程（背下来）

```
改完内容 → 逐个签嵌套二进制 → 签 .app → 验 codesign/spctl → zip → 公证 → staple app
        → 出 dmg → 签 dmg → 公证 → staple dmg → 验 spctl → 发布
```
