#!/usr/bin/env bash
set -euo pipefail
crm_project_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$crm_project_dir"
if [[ -f dist-server/scripts/replace-admin.js ]]; then
  exec node dist-server/scripts/replace-admin.js "$@"
elif [[ -x node_modules/.bin/tsx ]]; then
  exec node_modules/.bin/tsx scripts/replace-admin.ts "$@"
else
  printf '缺少已构建脚本或本地 tsx，请先安装依赖并构建配套版本。\n' >&2
  exit 1
fi
