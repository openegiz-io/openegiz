# OpenEgiz × «Казахмыс»: замкнутый контур Шатыркульской ОФ

[English version](README.md)

Цифровой двойник **Шатыркульской обогатительной фабрики** (Шуский район, Жамбылская область)
для `kazakhmys.egiz.net`. Здесь виден весь контур: физическая модель фабрики, MPC с
ограничениями, **защитный шлюз** OpenEgiz, который проверяет каждую уставку до исполнительного
механизма, журнал команд `command_log` и цифровая нить **ISO 23247** от проектной схемы до
партии концентрата или заявки на ремонт насоса.

**Что работает сейчас.** Фабрику моделирует физический симулятор в реальном времени. OpenEgiz
не подключён к АСУ ТП фабрики: `/health` всегда отвечает `"simulated": true` и
`"plant_dcs_connected": false`. В пилоте тот же шлюз и те же двойники подключаются к фабрике по
OPC UA. Архитектура выстроена в соответствии с ISO 23247; это не заявление о сертификации.

Открытые данные о фабрике (в интерфейсе без значка): пуск в июле 2024 года, 1,2 млн т/год
медно-сульфидной руды месторождений Шатыркуль и Жайсан, около 98,6 тыс. т/год медного
концентрата. Все остальные числа (питание 150 т/ч, индекс Бонда 13,5 → 16,9 кВт·ч/т, лимит
мощности −12 %, вибрация и ресурс насоса, пределы уставок, нижняя граница качества концентрата)
— параметры симулятора, они помечены `СИМ` или `СЦЕНАРИЙ`.

## Запуск

Автономный режим, отдельный проект Compose `openegiz-km`, портал на локальном порту 8092:

```bash
docker compose -p openegiz-km -f deploy/compose/docker-compose.example-kazakhmys.yml \
  up -d --build kazakhmys-portal
curl -fsS http://127.0.0.1:8092/health
# откройте http://127.0.0.1:8092/   (?notour=1 — без тура)
```

То же из корня репозитория через make: `make example-kazakhmys` (сборка и запуск),
`make e2e-kazakhmys` (браузерный E2E против `http://127.0.0.1:8092`) и
`make example-kazakhmys-down` (удаляет только контейнеры проекта `openegiz-km`).

Без Docker (Python 3.12):

```bash
python3 -m venv /tmp/km-venv && /tmp/km-venv/bin/pip install -r examples/kazakhmys/portal/requirements.txt
KM_PORT=8092 /tmp/km-venv/bin/python examples/kazakhmys/portal/server.py
```

Тесты (симулятор, MPC, обмен по OPC UA, портал, GLB): `/tmp/km-venv/bin/pip install -r examples/kazakhmys/sim/requirements-dev.txt && /tmp/km-venv/bin/python -m pytest examples/kazakhmys/tests`
(`KM_SKIP_SLOW=1` пропускает тест резервного решателя SciPy).

Параметры адреса: `?notour=1`, `?lang=ru|kk|en`, `?view=plant|map`, `?model=glb`,
`?renderer=canvas2d`, `?preset=<камера>`, `?offline=1` (карта-сетка без подложки), `?debug=1`.

## Автономный и живой режимы

| | `KM_BACKEND=standalone` (по умолчанию) | `KM_BACKEND=live` (профиль Compose `live`) |
|---|---|---|
| Фабрика | `sim/engine.py` в процессе портала | OPC UA-сервер `shatyrkul-sim` (asyncua) |
| MPC | в процессе, каждые 5 с модельного времени | `kazakhmys-mpc-worker` через живые сообщения Ditto |
| Защитный шлюз | `SafetyGate` этапа 2a, импорт из `services/control-gateway` | сервис `control-gateway` |
| `command_log` | в памяти, у каждого посетителя свой | PostgreSQL `control_audit.command_log` |
| Цифровая нить | реестр в памяти в форматах extended-api | extended-api `/api/digital-thread/*` |
| Посетители | своя фабрика-песочница на cookie `km_session` (до 24, простой 15 мин) | одна общая фабрика |

Автономному режиму ничего больше не нужно: у каждого посетителя своя фабрика, поэтому чужой
стоп-кран или смена режима его не затрагивают. Живой режим ставится поверх основного стека и
оверлея control-gateway; команды — в шапке `deploy/compose/docker-compose.example-kazakhmys.yml`.
Оверлей производственного профиля `docker-compose.example-kazakhmys.prod.yml` убирает порт
на хосте.

## Архитектура

```
браузер (ES-модули, без CDN)                       portal/server.py (aiohttp :8088)
  app.js  store  dock  drawer  chart               ├─ static/  (IBM Plex, three.js r149, MapLibre)
  cutaway3d (метки, Canvas2D) / glb_loader        ├─ REST /api/*  + SSE /api/stream
  map.js (5 фабрик, рельеф / спутник / офлайн)     ├─ standalone: песочница на посетителя
  tour.js (6 сцен)                                 │    PlantEngine ─ MPC ─ SafetyGate ─ OPC UA в процессе
                                                   │    command_log (InMemoryAuditStore) ─ реестр цифровой нити
                                                   └─ live: control-gateway + extended-api + Ditto + shatyrkul-sim
```

- `common/schema.py` — единый источник двойников, уставок, сценариев, KPI и имён узлов.
- `policy.shatyrkul.json` — политика шлюза: 5 записываемых уставок, блокировки снижения
  оборотов насоса по подшипнику и ограничения питания при перегрузке мельницы; этап 2a
  загружает её без изменений.
- `sim/` — физика, MPC, фасад движка, OPC UA-симулятор и воркеры живого режима.
- `portal/` — `server.py` (HTTP, сессии, статика), `backend_standalone.py`,
  `backend_live.py`, `ledger.py` (цифровая нить), `views.py` (форматы ответов).
- `STAGE2B_CONTRACT.md` — обязательный контракт API, потока, DOM и токенов.

Основные адреса: `GET /health`, `/api/meta`, `/api/state`, `/api/history`, `/api/stream` (SSE),
`/api/twins/{thingId}`, `/api/commands`, `/api/proposals`, `/api/thread/current`;
`POST /api/mode`, `/api/kill-switch`, `/api/scenario`, `/api/setpoints`,
`/api/proposals/{id}/approve|reject`; только в автономном режиме: `POST /api/sim/reset`,
`/api/sim/advance`.

## Фабрики на карте

Пять обогатительных фабрик «Казахмыса» из `portal/static/data/sites.json`: Шатыркульская
(в фокусе), Жезказганская, Балхашская, Нурказганская и Карагайлинская. Точки стоят в
приблизительных центрах районов. Подложки «рельеф» и «спутник» (Esri) необязательны: без сети
карта переходит на офлайн-контур Казахстана на бумажной сетке.

DigitalEgiz Lab, КазНУ им. аль-Фараби (Алматы). Ядро под лицензиями MIT / Apache 2.0.
