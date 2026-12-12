#!/bin/sh
# FocusGlass Pulse — автозапуск связки BrainBit(BLE) -> агент -> сервер.
# Запускается из sway (exec). Держит пайплайн живым: упал BLE/демка — перезапуск.
#
# Токен берём из файла (не хардкодим в конфиге). Путь к репо/URL — правь под себя.
REPO="${FG_REPO:-$HOME/neurofit}"
PROBE="$REPO/tools/linux-bci-probe/target/release/linux-bci-probe"
AGENT="$REPO/client/pulse_agent.py"
URL="${FG_URL:-https://rnd.y2k.rest/brainbit}"
TOKEN_FILE="${FG_TOKEN_FILE:-$HOME/.config/focusglass-pulse.token}"

[ -r "$TOKEN_FILE" ] || { echo "нет токена: $TOKEN_FILE" >&2; exit 1; }
TOKEN="$(cat "$TOKEN_FILE")"

# NeuroSDK2 общается с ободком напрямую. Если BrainBit подключён в системном
# BlueZ (например, «подключили» в настройках ОС), BlueZ держит соединение и
# createSensor падает с кодом 108. Поэтому перед каждым запуском выкидываем
# любой BrainBit из BlueZ (disconnect + remove) — на связь это не влияет,
# демка находит его своим сканером.
clean_bluez() {
    command -v bluetoothctl >/dev/null 2>&1 || return 0
    bluetoothctl devices 2>/dev/null | awk "/BrainBit/ {print \$2}" | while read -r mac; do
        bluetoothctl disconnect "$mac" >/dev/null 2>&1
        bluetoothctl remove "$mac" >/dev/null 2>&1
    done
}

# Бинарь демки сам делает re-exec с LD_LIBRARY_PATH к vendor/neurosdk2-deps.
while :; do
    clean_bluez
    "$PROBE" --stream \
        | python3 "$AGENT" run --url "$URL" --token "$TOKEN"
    echo "[focusglass-pulse] пайплайн упал, рестарт через 5с" >&2
    sleep 5
done
