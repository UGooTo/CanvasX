; CanvasX Windows 安装包（自写脚本，不依赖 tauri 联网下载 NSIS 插件）
; 用法：
;   makensis /DSTAGE=<已组装好的 CanvasX 目录> /DOUTFILE=<输出 exe> scripts/installer.nsi

Unicode True
SetCompressor /SOLID lzma

!ifndef STAGE
  !define STAGE "..\..\cx-pack\CanvasX"
!endif
!ifndef OUTFILE
  !define OUTFILE "..\..\release\CanvasX-0.1.0-x64-setup.exe"
!endif
!ifndef VERSION
  !define VERSION "0.1.0"
!endif

Name "CanvasX ${VERSION}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\CanvasX"
InstallDirRegKey HKCU "Software\CanvasX" "InstallDir"
RequestExecutionLevel user
ShowInstDetails show
ShowUninstDetails show

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "CanvasX"
VIAddVersionKey "CompanyName" "DingYuChun"
VIAddVersionKey "LegalCopyright" "Copyright (c) 2026 DingYuChun"
VIAddVersionKey "FileDescription" "CanvasX 鱼骨无限画布全能版"
VIAddVersionKey "FileVersion" "${VERSION}"

Page directory
Page instfiles
UninstPage uninstConfirm
UninstPage instfiles

Section "CanvasX（必需）" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  ; 支持静默安装：/S 时不弹覆盖确认
  SetOverwrite on
  File /r "${STAGE}\*.*"

  CreateDirectory "$SMPROGRAMS\CanvasX"
  CreateShortCut "$SMPROGRAMS\CanvasX\CanvasX.lnk" "$INSTDIR\canvasx-desktop.exe" "" "$INSTDIR\canvasx-desktop.exe" 0
  CreateShortCut "$SMPROGRAMS\CanvasX\卸载 CanvasX.lnk" "$INSTDIR\uninstall.exe"
  CreateShortCut "$DESKTOP\CanvasX.lnk" "$INSTDIR\canvasx-desktop.exe" "" "$INSTDIR\canvasx-desktop.exe" 0

  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKCU "Software\CanvasX" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CanvasX" "DisplayName" "CanvasX"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CanvasX" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CanvasX" "Publisher" "DingYuChun"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CanvasX" "DisplayIcon" "$INSTDIR\canvasx-desktop.exe"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CanvasX" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CanvasX" "NoModify" "1"
  WriteRegStr HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CanvasX" "NoRepair" "1"
  WriteRegDWORD HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CanvasX" "EstimatedSize" 90000
SectionEnd

Section "Uninstall"
  Delete "$DESKTOP\CanvasX.lnk"
  Delete "$SMPROGRAMS\CanvasX\CanvasX.lnk"
  Delete "$SMPROGRAMS\CanvasX\卸载 CanvasX.lnk"
  RMDir "$SMPROGRAMS\CanvasX"
  DeleteRegKey HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall\CanvasX"
  DeleteRegKey HKCU "Software\CanvasX"
  ; 保留用户数据（%APPDATA%\CanvasX），只删程序目录
  Delete "$INSTDIR\uninstall.exe"
  RMDir /r "$INSTDIR"
SectionEnd
