# macOS 签名与公证 / Windows 代码签名

## 为什么必须做

macOS Gatekeeper 默认拦截未签名、未公证的应用：用户双击会看到「已损坏，无法打开」。
这是桌面级应用发布的硬性步骤，跳过等于发布失败。Windows 未签名则会触发 SmartScreen 警告。

## macOS

前置：Apple Developer 账号、Developer ID Application 证书、App 专用密码、Team ID。

```bash
# 1) 用 Developer ID 对 .app 内所有嵌套代码签名
codesign --force --options runtime --deep --sign "Developer ID Application: <你的名字> (<TEAMID>)" \
  --entitlements apps/desktop/src-tauri/entitlements.plist \
  apps/desktop/src-tauri/target/release/bundle/macos/CanvasX.app

# 2) 生成用于公证的 zip
ditto -c -k --keepParent \
  apps/desktop/src-tauri/target/release/bundle/macos/CanvasX.app CanvasX.zip

# 3) 提交公证（凭证预先存入钥匙串）
xcrun notarytool store-credentials "CanvasX-NC" \
  --apple-id "<APPLE_ID>" --team-id "<TEAMID>" --password "<APP_SPECIFIC_PASSWORD>"
xcrun notarytool submit CanvasX.zip --keychain-profile "CanvasX-NC" --wait

# 4) 装订公证票据
xcrun stapler staple apps/desktop/src-tauri/target/release/bundle/macos/CanvasX.app

# 5) 再生成 .dmg 并对 dmg 签名 + 公证
```

`tauri.conf.json` 已设置 `macOS.minimumSystemVersion = 11.0`。
若需 universal 二进制：`npm --prefix apps/desktop run build -- --target universal-apple-darwin`。

## Windows

```powershell
signtool sign /fd SHA256 /tr http://timestamp.digicert.com /td SHA256 `
  /f "<证书.pfx>" /p "<证书密码>" `
  "apps\desktop\src-tauri\target\release\bundle\nsis\CanvasX_0.1.0_x64-setup.exe"
```

建议 EV 代码签名证书（可立即获得 SmartScreen 信誉）。证书与密码通过 CI Secrets 注入，
**绝不写入仓库**。

## CI

`.github/workflows/release.yml` 用 `tauri-apps/tauri-action` 在 tag 推送时自动构建双平台安装包；
签名相关变量（APPLE_* / WINDOWS_PFX）以 GitHub Secrets 提供，未配置时仅产出未签名产物供内测。
