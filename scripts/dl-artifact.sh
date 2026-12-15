#!/usr/bin/env bash
# 稳健下载 CI 产物：自动处理 SAS 过期（每 10 分钟换一次重定向 URL）+ 断点续传。
set -u
OUT="C:/Users/jayib/Documents/CanvasX/dist-artifacts/ci-fix/canvasx-windows-x64.zip"
ARTIFACT_ID="16607400494"
TOTAL=150017728

get_url() {
  local tok
  tok=$(gh auth token)
  curl -sS -I -H "Authorization: token $tok" \
    "https://api.github.com/repos/UGooTo/CanvasX/actions/artifacts/${ARTIFACT_ID}/zip" \
    2>/dev/null | grep -i "^Location:" | sed 's/[Ll]ocation: //' | tr -d '\r'
}

while true; do
  sz=$(stat -c%s "$OUT" 2>/dev/null || echo 0)
  if [ "$sz" -ge "$TOTAL" ]; then
    echo "DONE size=$sz/$TOTAL"
    break
  fi
  URL=$(get_url)
  if [ -z "$URL" ]; then
    echo "[$(date +%H:%M:%S)] 获取重定向 URL 失败，8 秒后重试"
    sleep 8
    continue
  fi
  echo "[$(date +%H:%M:%S)] 续传 @ $sz / $TOTAL"
  curl -sS -C - -o "$OUT" "$URL"
  rc=$?
  echo "[$(date +%H:%M:%S)] curl 退出码 $rc，当前 $(( $(stat -c%s "$OUT" 2>/dev/null || echo 0) )) 字节"
  # curl -C - 在远端拒绝续传或 SAS 过期时会快速失败，这里小睡再循环
  sleep 3
done
