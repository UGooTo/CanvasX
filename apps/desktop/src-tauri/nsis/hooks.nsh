; CanvasX 安装/卸载钩子
; 根因：主程序退出时 Rust 端会 kill sidecar，但若应用被强杀/异常退出，
; sidecar（canvasx-sidecar.exe）会残留并锁住文件，导致覆盖安装报
; 「无法打开要写入的文件」。这里在覆盖文件前 / 卸载删文件前，强制结束残留进程。

!macro NSIS_HOOK_PREINSTALL
  DetailPrint "Closing leftover CanvasX backend process..."
  nsExec::ExecToStack 'taskkill /F /IM canvasx-sidecar.exe /T'
  Pop $0
  ; 兼容旧版（v0.1.22 及更早）的 pythonw sidecar
  nsExec::ExecToStack 'taskkill /F /IM pythonw.exe /T'
  Pop $0
  Sleep 500
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  DetailPrint "Closing leftover CanvasX backend process..."
  nsExec::ExecToStack 'taskkill /F /IM canvasx-sidecar.exe /T'
  Pop $0
  nsExec::ExecToStack 'taskkill /F /IM pythonw.exe /T'
  Pop $0
  Sleep 500
!macroend
