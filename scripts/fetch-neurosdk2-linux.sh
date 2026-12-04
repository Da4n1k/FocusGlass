#!/usr/bin/env bash
# Скачивает официальную Linux-библиотеку BrainBit NeuroSDK2 (libneurosdk2.so)
# в src-tauri/vendor/ (gitignored). Linux-аналог scripts/fetch-neurosdk2.ps1.
#
# Источник: https://github.com/BrainbitLLC/linux_neurosdk2 (raw_lib/)
# Сборка вендора: x86_64, Astra Linux CE 2.12 / Ubuntu 24.04.
#
# Использование:
#   scripts/fetch-neurosdk2-linux.sh            # только libneurosdk2.so
#   scripts/fetch-neurosdk2-linux.sh --deps     # + комплект зависимостей (libc++, libffi.so.6 и т.д.)
#   scripts/fetch-neurosdk2-linux.sh --force     # перекачать, даже если файл на месте
set -euo pipefail

REPO_RAW="https://raw.githubusercontent.com/BrainbitLLC/linux_neurosdk2/main"
SO_URL="$REPO_RAW/raw_lib/libneurosdk2.so"
DEPS_BASE="$REPO_RAW/raw_lib/dependencies"
MIN_BYTES=1000000

# LLVM C++ runtime, которого обычно нет в дистрибутивах на libstdc++ (напр. Void):
# именно его не хватает libneurosdk2.so. Остальные зависимости (glib, gio, ffi,
# uuid, z…) почти всегда есть в системе, и подкладывать их не нужно. ВАЖНО: НЕ тянем
# vendored glibc/ld-linux — смешивать их с системным бинарником через LD_LIBRARY_PATH
# опасно. Полный комплект при необходимости: raw_lib/dependencies в linux_neurosdk2.
DEPS=(
  "libc++.so.1" "libc++abi.so.1"
)

FORCE=0
WITH_DEPS=0
for arg in "$@"; do
  case "$arg" in
    --force) FORCE=1 ;;
    --deps) WITH_DEPS=1 ;;
    -h|--help) grep '^#' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "Неизвестный аргумент: $arg" >&2; exit 2 ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
VENDOR_DIR="$REPO_ROOT/src-tauri/vendor"
TARGET_SO="$VENDOR_DIR/libneurosdk2.so"

mkdir -p "$VENDOR_DIR"

# Проверяет, что файл — ELF-библиотека достаточного размера.
assert_valid_elf() {
  local path="$1"
  [[ -f "$path" ]] || { echo "Файл не найден: $path" >&2; return 1; }
  local size
  size=$(stat -c%s "$path")
  if (( size < MIN_BYTES )); then
    echo "Некорректный размер $path ($size байт; ожидалось > $MIN_BYTES)." >&2
    return 1
  fi
  # ELF magic: 0x7f 45 4c 46
  local magic
  magic=$(head -c4 "$path" | od -An -tx1 | tr -d ' \n')
  if [[ "$magic" != "7f454c46" ]]; then
    echo "Нет ELF-заголовка в $path (magic=$magic)." >&2
    return 1
  fi
  return 0
}

download() {
  local url="$1" dst="$2"
  local tmp="$dst.tmp"
  rm -f "$tmp"
  echo "Скачивание $url"
  curl -fL --retry 3 --retry-delay 2 --connect-timeout 20 -o "$tmp" "$url"
  mv -f "$tmp" "$dst"
}

if [[ -f "$TARGET_SO" && "$FORCE" -eq 0 ]]; then
  if assert_valid_elf "$TARGET_SO"; then
    echo "libneurosdk2.so уже на месте и валиден ($(stat -c%s "$TARGET_SO") байт): $TARGET_SO"
  else
    echo "Существующий libneurosdk2.so не прошёл проверку — перекачиваю..." >&2
    download "$SO_URL" "$TARGET_SO"
    assert_valid_elf "$TARGET_SO"
  fi
else
  download "$SO_URL" "$TARGET_SO"
  assert_valid_elf "$TARGET_SO"
fi

echo "OK: $TARGET_SO"

if [[ "$WITH_DEPS" -eq 1 ]]; then
  DEPS_DIR="$VENDOR_DIR/neurosdk2-deps"
  mkdir -p "$DEPS_DIR"
  echo "Скачивание комплекта зависимостей в $DEPS_DIR"
  for dep in "${DEPS[@]}"; do
    download "$DEPS_BASE/$dep" "$DEPS_DIR/$dep" || echo "  пропущено: $dep" >&2
  done
  echo
  echo "Зависимости рядом с библиотекой нужны, если в системе нет libc++/libffi.so.6."
  echo "Перед запуском добавьте их в путь поиска:"
  echo "  export LD_LIBRARY_PATH=\"$DEPS_DIR:\$LD_LIBRARY_PATH\""
fi

echo
echo "Готово. Библиотеку найдут и основное приложение, и tools/linux-bci-probe"
echo "(поиск включает src-tauri/vendor/). Либо укажите путь явно:"
echo "  export NEUROSDK2_LIB_PATH=\"$TARGET_SO\""
