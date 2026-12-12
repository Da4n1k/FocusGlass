#!/usr/bin/env bash
# Запуск демки с подстановкой пути к зависимостям libneurosdk2.so.
# Нужно, когда в системе нет libc++/libc++abi (например, Void Linux): недостающие
# библиотеки берутся из src-tauri/vendor/neurosdk2-deps (scripts/fetch-neurosdk2-linux.sh --deps).
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$HERE/../.." && pwd)"
DEPS="$ROOT/src-tauri/vendor/neurosdk2-deps"
BIN="$HERE/target/release/linux-bci-probe"

if [[ -d "$DEPS" ]]; then
  export LD_LIBRARY_PATH="$DEPS:${LD_LIBRARY_PATH:-}"
fi

if [[ ! -x "$BIN" ]]; then
  echo "Бинарник не найден — собираю (cargo build --release)..." >&2
  (cd "$HERE" && cargo build --release)
fi

exec "$BIN" "$@"
