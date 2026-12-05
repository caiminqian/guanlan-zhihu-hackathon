#!/usr/bin/env bash
# 观澜 Guanlan — 缓存预热脚本
#
# 作用：把 /api/hot、/api/board 和 3 个固定话题的结果提前灌进后端内存缓存，
#       评委打开首页即有内容，不用现场等首次构建。
#
# 用法：
#   bash scripts/warm.sh                 # 全量预热（热榜 + 争议榜 + 3 个话题）
#   bash scripts/warm.sh --only-board    # 只预热今日争议榜
#   bash scripts/warm.sh --skip-board    # 只预热 3 个固定话题
#   bash scripts/warm.sh --dry-run       # 只检查服务是否就绪，不发请求（不扣额度）
#
# 可调环境变量：
#   GUANLAN_BASE      服务地址，默认 http://127.0.0.1:8787
#   HOT_TIMEOUT       /api/hot 超时秒数，默认 90
#   BOARD_TIMEOUT     /api/board 超时秒数，默认 300（首次构建实测约 90 秒）
#   TOPIC_TIMEOUT     /api/topic 超时秒数，默认 240
#   RETRY_COOLDOWN    失败重试前的等待秒数，默认 15
#
# 额度注意：/api/board 首次构建约消耗 知乎/全网搜索 6–8 次 + 直答 6–8 次；
# 每个话题约消耗 搜索 2 次 + 直答 3 次。命中缓存时不重复扣费，所以脚本对
# 每个请求最多只重试一次，且重试前先冷却，等首建落地进缓存。
#
# 注意：接口失败的结果同样会被后端缓存（话题 30 分钟、争议榜 6 小时）。若某个
# 步骤两次都是 0 秒失败，多半是命中了失败缓存，重跑无意义——等缓存过期，或重启
# 服务（node server.mjs，重启会清空内存缓存，包括已建好的争议榜）后重跑。
# 服务没在跑时脚本会自动拉起（node server.mjs，日志续写 server.log）。

set -u -o pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

PORT="${GUANLAN_PORT:-8787}"
BASE="${GUANLAN_BASE:-http://127.0.0.1:${PORT}}"
HOT_TIMEOUT="${HOT_TIMEOUT:-90}"
BOARD_TIMEOUT="${BOARD_TIMEOUT:-300}"
TOPIC_TIMEOUT="${TOPIC_TIMEOUT:-240}"
RETRY_COOLDOWN="${RETRY_COOLDOWN:-15}"

TOPICS=(
  "如何看待AI取代程序员"
  "如何看待马斯克离开深圳，突访上海？"
  "酒店的浴室为什么大多是透明的？"
)

SKIP_HOT=0
SKIP_BOARD=0
SKIP_TOPICS=0
DRY_RUN=0

usage() {
  sed -n '2,30p' "${BASH_SOURCE[0]}"
}

while [ $# -gt 0 ]; do
  case "$1" in
    --skip-hot)    SKIP_HOT=1 ;;
    --skip-board)  SKIP_BOARD=1 ;;
    --skip-topics) SKIP_TOPICS=1 ;;
    --only-board)  SKIP_HOT=1; SKIP_TOPICS=1 ;;
    --only-topics) SKIP_HOT=1; SKIP_BOARD=1 ;;
    --dry-run)     DRY_RUN=1 ;;
    -h|--help)     usage; exit 0 ;;
    *) echo "未知参数：$1" >&2; usage; exit 2 ;;
  esac
  shift
done

FAIL=0
T_START=$(date +%s)

# ---------- 工具函数 ----------

# fetch <输出文件> <超时秒> <curl 额外参数...>  -> 打印 HTTP 状态码，正文落文件
fetch() {
  local out="$1" tmo="$2"
  shift 2
  curl -sS -o "$out" -w '%{http_code}' --max-time "$tmo" "$@" 2>/dev/null
}

# 单次尝试：attempt <标签> <超时> <校验函数> <curl 参数...>
attempt() {
  local label="$1" tmo="$2" judge="$3"
  shift 3
  local out code verdict t0 t1 rc
  out="$(mktemp -t guanlan-warm.XXXXXX)"
  t0=$(date +%s)
  code=$(fetch "$out" "$tmo" "$@")
  rc=$?
  t1=$(date +%s)
  if [ "$rc" -ne 0 ] || [ "$code" != "200" ]; then
    echo "  ✗ ${label}：HTTP=${code:-000}（$((t1 - t0))s）"
    rm -f "$out"
    return 1
  fi
  if verdict="$("$judge" "$out" 2>&1)"; then
    echo "  ✓ ${label}（$((t1 - t0))s）"
    printf '%s\n' "$verdict" | sed 's/^/      /'
    rm -f "$out"
    return 0
  else
    echo "  ✗ ${label}（$((t1 - t0))s）内容不合格：$(printf '%s' "$verdict" | head -3)"
    rm -f "$out"
    return 1
  fi
}

# 失败重试一次（重试前冷却，避免与仍在后台进行的首建并发）
attempt_retry() {
  local label="$1" tmo="$2" judge="$3"
  shift 3
  if attempt "$label" "$tmo" "$judge" "$@"; then
    return 0
  fi
  echo "  → ${RETRY_COOLDOWN}s 后重试一次（若首建已完成，本次直接命中缓存、不再扣额度）"
  sleep "$RETRY_COOLDOWN"
  if attempt "${label}（重试）" "$tmo" "$judge" "$@"; then
    return 0
  fi
  return 1
}

judge_hot() {
  python3 -c '
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception as e:
    print("JSON 解析失败:", e); sys.exit(1)
if isinstance(d, dict) and d.get("error"):
    print("接口报错:", d["error"]); sys.exit(1)
items = (d.get("Data") or {}).get("Items") or []
print("热榜 %d 条" % len(items))
sys.exit(0 if items else 1)
' "$1"
}

judge_board() {
  python3 -c '
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception as e:
    print("JSON 解析失败:", e); sys.exit(1)
if isinstance(d, dict) and d.get("error"):
    print("接口报错:", d["error"]); sys.exit(1)
rows = d.get("rows") or []
print("构建时间 %s，有效行 %d" % (d.get("at", "?"), len(rows)))
for r in rows:
    c = r.get("counts") or {}
    print("  score=%-3s 支持%-2s 反对%-2s 中立%-2s | %s"
          % (r.get("score"), c.get("支持"), c.get("反对"), c.get("中立"),
             (r.get("title") or "")[:36]))
if not rows:
    print("争议榜为空（榜单构建全失败，缓存里已存了空结果，需排查额度/代理）")
sys.exit(0 if rows else 1)
' "$1"
}

judge_topic() {
  python3 -c '
import json, sys
try:
    d = json.load(open(sys.argv[1]))
except Exception as e:
    print("JSON 解析失败:", e); sys.exit(1)
if isinstance(d, dict) and d.get("error"):
    print("接口报错:", d["error"]); sys.exit(1)
items = d.get("items") or []
gl = d.get("globalItems") or []
spec = d.get("spectrum") or {}
pro = d.get("pro") or {}
con = d.get("con") or {}
if pro.get("error") or con.get("error"):
    print("正/反方直答失败:", pro.get("error") or con.get("error")); sys.exit(1)
print("知乎回答 %d 条，全网 %d 条，立场分类 %s，争议指数 %s"
      % (len(items), len(gl), "有" if spec.get("items") else "无", spec.get("score", "-")))
c = spec.get("counts") or {}
if c:
    print("  支持 %s / 反对 %s / 中立 %s；核心分歧：%s"
          % (c.get("支持"), c.get("反对"), c.get("中立"), (spec.get("crux") or "无")[:60]))
print("  正方总结 %d 字节 / 反方总结 %d 字节（原文已就绪）"
      % (len(json.dumps(pro, ensure_ascii=False)), len(json.dumps(con, ensure_ascii=False))))
sys.exit(0 if items else 1)
' "$1"
}

# ---------- 1. 服务在不在 ----------

echo "== 观澜预热 @ ${BASE} =="

if curl -sf -o /dev/null --max-time 5 "$BASE/"; then
  echo "服务已在运行。"
else
  if [ "$DRY_RUN" = "1" ]; then
    echo "服务未运行；--dry-run 模式下不启动，退出。" >&2
    exit 1
  fi
  echo "服务未运行，拉起 node server.mjs …"
  ( cd "$ROOT" && nohup node server.mjs >> server.log 2>&1 & echo $! > server.pid )
  READY=0
  for _ in $(seq 1 30); do
    sleep 1
    if curl -sf -o /dev/null --max-time 3 "$BASE/"; then
      READY=1
      break
    fi
  done
  if [ "$READY" != "1" ]; then
    echo "服务启动失败（见 ${ROOT}/server.log），退出。" >&2
    exit 1
  fi
  echo "服务已启动，pid $(cat "$ROOT/server.pid")。"
fi

if [ "$DRY_RUN" = "1" ]; then
  echo "--dry-run：不发任何请求，直接结束（不扣额度）。"
  exit 0
fi

# ---------- 2. 热榜 ----------

if [ "$SKIP_HOT" = "0" ]; then
  echo ""
  echo "[1/3] /api/hot"
  if ! attempt_retry "热榜" "$HOT_TIMEOUT" judge_hot "$BASE/api/hot"; then
    FAIL=$((FAIL + 1))
  fi
else
  echo ""
  echo "[1/3] /api/hot 已跳过"
fi

# ---------- 3. 今日争议榜 ----------

echo ""
if [ "$SKIP_BOARD" = "0" ]; then
  echo "[2/3] /api/board（首次构建约 90 秒，最长等 ${BOARD_TIMEOUT}s）"
  if ! attempt_retry "今日争议榜" "$BOARD_TIMEOUT" judge_board "$BASE/api/board"; then
    FAIL=$((FAIL + 1))
  fi
else
  echo "[2/3] /api/board 已跳过"
fi

# ---------- 4. 固定话题（串行，避免并发重复构建） ----------

echo ""
if [ "$SKIP_TOPICS" = "0" ]; then
  echo "[3/3] /api/topic × ${#TOPICS[@]}"
  i=0
  for q in "${TOPICS[@]}"; do
    i=$((i + 1))
    echo "  (${i}/${#TOPICS[@]}) ${q}"
    if ! attempt_retry "话题 ${q}" "$TOPIC_TIMEOUT" judge_topic \
        -G --data-urlencode "q=${q}" "$BASE/api/topic"; then
      FAIL=$((FAIL + 1))
    fi
  done
else
  echo "[3/3] /api/topic 已跳过"
fi

# ---------- 5. 首页可达 ----------

echo ""
CODE=$(fetch /dev/null 20 "$BASE/")
if [ "$CODE" = "200" ]; then
  echo "首页 GET / → 200"
else
  echo "首页 GET / → ${CODE:-000}（非 200）"
  FAIL=$((FAIL + 1))
fi

echo ""
echo "== 完成，用时 $(( $(date +%s) - T_START ))s，失败步骤 ${FAIL} 个 =="
if [ "$FAIL" != "0" ]; then
  echo "有步骤未通过。已成功的部分重跑会命中缓存、不重复扣额度；失败步骤若再次秒失败，
说明失败结果已进缓存（话题 30 分钟 / 争议榜 6 小时），需等过期或重启服务后再跑。"
fi
exit "$FAIL"
