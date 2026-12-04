# Запуск и сборка под Linux

Windows и Linux используют одну кодовую базу. Cargo-профили `dev` / `release`
определяют оптимизацию, а не ОС. Tauri автоматически объединяет
`src-tauri/tauri.conf.json` с конфигом целевой платформы:

- `tauri.linux.conf.json` — пакеты DEB и AppImage;
- `tauri.windows.conf.json` — установщик NSIS, сборка на Windows.

Передавать `--config` вручную не нужно. Linux-конфиг не превращает Linux-сборку
в Windows-сборку и наоборот. Windows собираем на Windows-виртуалке по
[существующей инструкции](WINDOWS_BUILD.md).

## Зависимости

Нужны Rust (через rustup), Node.js с npm, C/C++ toolchain и системные библиотеки
Tauri. GTK/WebKitGTK нужны самой оболочке, интерфейс остаётся на React.

Arch Linux:

```bash
sudo pacman -S --needed base-devel webkit2gtk-4.1 libappindicator-gtk3 librsvg patchelf
```

Ubuntu 22.04 / 24.04:

```bash
sudo apt update
sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf libssl-dev
```

## Запуск

Из корня репозитория, не из `src-tauri`:

```bash
npm ci
npm run desktop:dev
```

Ошибка `tauri: command not found` при `npm run tauri dev` означает, что локальный
CLI не установлен: сначала выполните `npm ci` с dev-зависимостями. Глобальная
установка Tauri CLI не требуется. `npm run dev` запускает только веб-интерфейс,
без нативного окна.

## Сборка

```bash
# Release-бинарник без установочных пакетов
npm run desktop:build:binary

# Release-бинарник и пакеты DEB / AppImage
npm run desktop:build
```

Бинарник: `src-tauri/target/release/focusglass`.
Пакеты: `src-tauri/target/release/bundle/`.
Обычный бинарник требует установленных runtime-библиотек Tauri на целевой машине.
Упаковка AppImage может потребовать дополнительных системных инструментов;
успешная сборка бинарника не подтверждает успешную упаковку.

## Wayland и X11

Запуск окна проверен в Arch Linux с niri / Wayland. Это не означает, что
проверены все функции оверлея: always-on-top, глобальный `Ctrl+Shift+G`,
максимизация и сквозные клики зависят от композитора и backend GTK.
В частности, X11-хоткей через XWayland не гарантирует работу поверх нативных
Wayland-приложений. Не включайте click-through, пока не проверите возврат
управления горячей клавишей в своём окружении.

Нативное регулируемое размытие для KDE/Wayland и X11/Fly:
[сборка и установка GPU-бэкендов](../native/README.md),
[отчёт с результатами и кадрами тестов](LINUX_EFFECT_REPORT.md).
Резервный layer-shell-бэкенд: [возможности и ограничения](LINUX_BLUR.md).
Не устанавливайте глобально `GDK_BACKEND` или переменные отключения ускорения
WebKit без конкретной воспроизводимой проблемы.

## Sway и другие тайловые Wayland-композиторы

Под Sway/Hyprland/river действует всё, что сказано выше про Wayland, плюс
специфика тайловых WM: оверлей-окна `overlay-*` — обычные toplevel и **не**
используют протокол `wlr-layer-shell` (Tauri/wry его не поддерживает). Поэтому:

- Sway по умолчанию **тайлит** новые окна — полноэкранный прозрачный слой
  «поверх всего» без правил не получится; окно встанет плиткой в раскладку.
- `always-on-top` и глобальный `Ctrl+Shift+G` на Wayland композитором не
  гарантируются (хоткей идёт через XWayland и не перехватывает нативные
  Wayland-окна).
- **Не включайте click-through**, пока не убедитесь, что возврат управления
  работает в вашем окружении, иначе можно остаться без способа вернуть фокус.

Если всё же нужен полноэкранный оверлей под Sway, пропишите правила композитора,
например в `~/.config/sway/config`:

```
for_window [app_id="focusglass"] floating enable, fullscreen enable
```

Для демонстрации БОС под Sway надёжнее использовать внутристраничный режим
(`npm run dev` в браузере) или окно панели с плавающим `FocusBarHUD`.

## Bluetooth / BrainBit на Linux

BLE-слой FocusGlass — это динамически загружаемая библиотека **NeuroSDK2**.
Загрузчик (`src-tauri/src/bci/neurosdk_ffi.rs`) на Linux ищет `libneurosdk2.so`;
скрипт `scripts/fetch-neurosdk2.ps1` скачивает **только** Windows-DLL, поэтому для
Linux библиотеку нужно получить отдельно.

У BrainBit есть официальная Linux-сборка (x86_64, Astra Linux CE / Ubuntu 24.04,
репозиторий `BrainbitLLC/linux_neurosdk2`). Скачать в `src-tauri/vendor/`:

```bash
scripts/fetch-neurosdk2-linux.sh          # только libneurosdk2.so
scripts/fetch-neurosdk2-linux.sh --deps   # + зависимости (libc++, libffi.so.6 …)
```

Библиотека зависит от `libc++`/`libffi.so.6`, которых в типичном дистрибутиве нет.
Если загрузка SDK падает на отсутствующем символе/`.so` — скачайте зависимости и
добавьте их в путь: `export LD_LIBRARY_PATH="$PWD/src-tauri/vendor/neurosdk2-deps:$LD_LIBRARY_PATH"`.
Явный путь: `export NEUROSDK2_LIB_PATH=/abs/path/to/libneurosdk2.so`.

Без этой библиотеки BLE-источник недоступен, но симулятор (`npm run dev`,
клавиши 1–5) работает без каких-либо нативных зависимостей.

### Быстрая проверка BLE и потока данных

Для изолированной проверки «связь поднимается / данные идут» на Linux есть
отдельная минимальная GUI-демка **без** оверлей-архитектуры:

```bash
cd tools/linux-bci-probe
cargo run --release
```

Она сканирует эфир, подключается к ободку, показывает сырые T3/T4/O1/O2,
сопротивление электродов и фактическую частоту потока (≈250 Гц).
Подробности — `tools/linux-bci-probe/README.md`.
