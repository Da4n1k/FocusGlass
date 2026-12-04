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

# Бинарь демки сам делает re-exec с LD_LIBRARY_PATH к vendor/neurosdk2-deps.
while :; do
    "$PROBE" --stream \
        | python3 "$AGENT" run --url "$URL" --token "$TOKEN"
    echo "[focusglass-pulse] пайплайн упал, рестарт через 5с" >&2
    sleep 5
done
