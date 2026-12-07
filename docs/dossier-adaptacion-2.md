# Dossier de hechos — FerryChat 2.x (CRM raíz) ↔ Nea `upstream/main`

Documento de lectura, sin recomendaciones. Cada afirmación cita `ruta:línea`. Lo que es inferencia va marcado **(inferencia)**. Lo no confirmado está en §7. No se ejecutó ningún test ni E2E: todo es lectura de código.

## 0. Versiones y commits

| Lado | Ruta | Rama | Commit | Versión |
|---|---|---|---|---|
| FerryChat A1 | `/Users/cgarcia/Repos/Solvia/ferrychat` | `main` | `7daee18` (2026-12-04) | `2.12.2` (`package.json`) |
| FerryChat A2 (desarrollo) | `/Users/cgarcia/orca/workspaces/ferrychat/issue-2-demo-local` | `carlosgarcia-cagm/issue-2-demo-local` | `1e5cb7c`, 18 commits sobre `main` | `2.12.2` (+2 líneas en `package.json`, sin subir) |
| Nea | `/Users/cgarcia/Repos/Solvia/nea-agent` | `main` = `upstream/main` = HEAD | `1f79ca7` (Merge PR #88) | último tag `2.0.2`; «Sin publicar» en `CHANGELOG.md:7` |

**Corrección de la premisa:** `upstream/main` **no** está 43 commits por delante de `main`. Ambos apuntan a `1f79ca7` (`git rev-list --left-right --count main...upstream/main` = `0 0`). El «ahead 43» de `git branch -vv` es respecto a `origin/main`.

**A1 vs A2 en contrato:** `git diff main HEAD` sobre `src/server/brains`, `src/server/bot`, `src/server/dispatch`, `src/app/api/bot`, `docs/openapi.json`, `src/server/lab/simular.ts`, `src/server/channels`, `src/lib/env.ts` solo cambia `src/lib/env.ts` (+2: bandera `PEDIDOS`). Sin cambios sin commit en esas rutas.

---

## 1. Contrato de despacho CRM → cerebro (FerryChat)

- **Activación:** `BRAIN_DISPATCH_URL` http(s) sin credenciales (`src/server/brains/config.ts:31-47`) y `BOT_API_KEY` ≥16 caracteres (`config.ts:16`, `:50-53`). Sin ellas, `problem: "url"` o `"sin_llave"`.
- **Disparo:** `despacharAlCerebro` (`src/server/dispatch/encolar.ts:21-87`) encola solo si la conversación tiene IA, no está en handoff, no es de prueba (`encolar.ts:49`) y `agent_profile.enabled` (`encolar.ts:51-56`).
- **Petición** (`src/server/brains/deliver.ts:297-337`): `POST`, `redirect: "manual"` (`:317`). Cabeceras (`:311-316`): `content-type: application/json`, `x-vocero-signature: sha256=<hex>`, `x-vocero-dispatch-id`, `x-vocero-organization` (slug o id). Nombres en `src/server/brains/contract.ts:352-354`.
- **Firma:** HMAC-SHA256 hex del cuerpo crudo con `BOT_API_KEY` (`contract.ts:364-369`). Se serializa una vez (`deliver.ts:302`) y se firma y envía ese mismo string (`:313`, `:319`).
- **Timeout de espera al 2xx:** 20 000 ms (`deliver.ts:31`).
- **Orden de claves del evento** (`armarEvento`, `contract.ts:172-225`; contrato según `contract.ts:167-170`):
  1. `dispatchId`
  2. `organization {id, slug}`
  3. `conversation {id, channel, aiEnabled, windowOpen, windowExpiresAt}` + `test: true` solo en Laboratorio (`contract.ts:201-209`)
  4. `contact {id, displayName, identity}` (`:210-214`); **sin teléfono**
  5. `messages` (`:215`), `firstMessageAt`, `lastMessageAt` (`:216-217`)
  6. `capabilities` (`:218-220`); en la práctica siempre presente: `["dispatch_superado","atencion_humana"]` (`deliver.ts:283`; `contract.ts:123`, `:130`, `:133-135`)
  7. `relaunch` solo si >0 (`contract.ts:221`; `deliver.ts:284`)
  8. `humanAttention` solo si hubo persona (`contract.ts:223`; `deliver.ts:285`)
- **Mensaje:** `id`, `at`, `type`, `text`, `mediaId` (`contract.ts:227-236`). Con adjunto: `mimeType`, `caption`, y `fileName` si existe (`:237-243`). `location {latitude, longitude, name?, address?}` si `type=location` (`:244-247`). `contacts [{name}]` si `type=contacts` (`:248-251`). `mediaId` = id de Graph o, en canales sociales con URL de origen, el id interno `ma_…` (`contract.ts:160-164`).
- **Ráfaga** (`deliver.ts:105-172`): últimos 20 mensajes (`:34`, `:126`); entrantes posteriores al último saliente (`:128-135`) más los «debidos» (`dispatch.message_ids`) que no tengan respuesta **humana** posterior (`:137-171`). Por eso pueden aparecer mensajes anteriores a una respuesta del agente. `messages` vacío no se entrega (`src/server/dispatch/worker.ts:208-211`).
- **Respuesta → efecto** (`clasificarRespuesta`, `contract.ts:400-414`; `worker.ts:213-254`):
  - `2xx` → entregado (`worker.ts:218-219`). Si entró un mensaje nuevo, encola otro despacho con los pendientes (`worker.ts:220-237`).
  - `429` y `≥500` → reintentable. Error de red o timeout → reintentable (`deliver.ts:324-333`).
  - Otro `4xx` y `3xx` → **no reintentable** → caduca y pasa a humano (`worker.ts:251-254`).
  - Hasta **3 intentos** (`outbox.ts:45`), espera `[1 s, 4 s]` (`outbox.ts:47`, `:50-53`).
  - Pasar a humano: `handoffReason: "error"` (`outbox.ts:450`, `:464`).
  - Worker: barrido cada 2000 ms (`worker.ts:40`); lease 180 000 ms (`outbox.ts:44`).
- **`dispatch_superado` (075):** el CRM devuelve `409 dispatch_superado` en `POST /api/bot/messages` solo si el cerebro manda `dispatchId` **y** `dropIfSuperseded: true` y hay un despacho posterior vivo (`src/app/api/bot/messages/route.ts:68-92`; `src/server/dispatch/outbox.ts:214-233`; `src/server/bot/respuesta.ts:48-50`).
- **`relaunch` (075):** `src/server/dispatch/red-de-seguridad.ts`: espera 10 min (`:40`), máximo 2 (`:44`), decisión pura (`:109-132`), traspaso `sin_respuesta` (`:272-291`). Relanzar crea **fila nueva con `dispatchId` nuevo** (`outbox.ts:85`, `relaunchCount` en `:96`) con `messageIds` pendientes (`red-de-seguridad.ts:331-336`).
- **`humanAttention` (076):** `src/server/brains/atencion-humana.ts:39-85` (solo si la IA no ha vuelto a contestar desde la última respuesta de una persona). Forma `since`, `lastTeamMessageAt`, `messages[] {at, author: "team"|"customer", type, text}` (`:91-106`). Topes 20 mensajes (`:27`) y 500 caracteres con recorte `…` (`:29`, `:32-37`).
- **Olvido (026):** mismo POST y firma, con `type: "conversation.deleted"` en el cuerpo (`contract.ts:312-350`, `:321`); cabecera `x-vocero-event` (`deliver.ts:386`). Un intento, 8 000 ms (`deliver.ts:346`, `:359-400`).

---

## 2. `/api/bot/*` del CRM raíz

**Auth** (`src/server/bot/auth.ts`): `X-API-Key` o `Authorization: Bearer` (`:54-60`), comparación en tiempo constante (`:79-85`). Sin `BOT_API_KEY` válida → `401 unauthorized` (`:25-28`, `:67`). 30 fallos/min por IP y luego `429 rate_limited` (`:40-47`, `:65-68`). Presupuesto 1200/min → `429` (`:38`, `:74-75`). Error: `{"error":{"code","message"}}` (`src/lib/api.ts:5-11`).

**Rutas existentes** (`src/app/api/bot/`): `availability, bookings, context, ficha, handoff, llm, media, messages, openapi.json, profile, reset, stage, typing`. **No existen:** `/api/bot/documentos`, `/api/bot/fuentes`, `/api/bot/agenda/*`, ni `src/app/api/brains`.

| Ruta | Entrada | Éxito | Errores tipados | Fuente |
|---|---|---|---|---|
| `GET /api/bot/context` | `identity` \| `waIdentity` \| `conversationId` | 200 (campos abajo) | 422 `invalid`; 404 `not_found`; 409 `no_org` | `context/route.ts:39-103` |
| `POST /api/bot/messages` | `{conversationId, text ≤4096, dispatchId?, dropIfSuperseded?}` | 200 `{messageId}` (en prueba: `status:"sent"`, se guarda y no se envía) | 404 `not_found`, `dispatch_desconocido`; 422 `conversacion_no_corresponde`, `invalid_body` (texto largo); 409 `dispatch_superado`, `ai_paused`, `window_closed`, `message_limit` | `messages/route.ts:31-133`; `bot/respuesta.ts:13-32` |
| `GET /api/bot/profile` | — | 200 `{profile, kb, resources, llm}` | 404 `no_profile` | `profile/route.ts:16-47`; `bot/profile.ts:27-40` |
| `POST /api/bot/llm/{ruta}` | cuerpo OpenAI-compatible | respuesta del proveedor | 401/402 `sin_credencial`; 504 `proveedor_sin_respuesta` | `llm/[...ruta]/route.ts:20-37`; `bot/llm-proxy.ts:26`, `:84-88` |
| `PUT /api/bot/ficha` | `{conversationId, ficha}` | 200 ficha completa | 404 `not_found`; 422 | `ficha/route.ts:10-54` |
| `POST /api/bot/stage` | `{conversationId, stage ≤200}` | 200 `{ok, changed, lead}` | 404 `not_found`/`sin_lead`; 409 `ai_paused`, `herramienta_apagada`, `etapa_no_permitida`; 422 `etapa_desconocida` | `stage/route.ts:9-48`; `bot/stage.ts:61-70`, `:78-197` |
| `POST /api/bot/handoff` | `{conversationId, reason?}` | 200 `{ok:true}` | 404 `not_found` | `handoff/route.ts:9-73` |
| `POST /api/bot/typing` | `{conversationId}` | 200 `{ok:false, reason}` o resultado | 404; 409 `no_connection` | `typing/route.ts:10-62` |
| `GET /api/bot/media/{id}` | `^[\w.-]{1,64}$` | binario | 422; 409 `no_connection`; 404; 413 `too_large` (16 MB); 502 | `media/[mediaId]/route.ts:16-112` |
| `POST /api/bot/reset` | `{conversationId}` | 200 | 404 | `reset/route.ts:9-97` |
| `GET /api/bot/availability` | `conversationId` (obligatorio), `date?`, `limit`, `perDay`, `days` | 200 `{slots[], diasConAgenda, query}` | 422 `invalid_body`; 404 **vacío** si AGENDA apagada; 404 con sobre si no existe la conversación | `availability/route.ts:18-153`; `src/server/agenda/flag.ts:49-51` |
| `POST /api/bot/bookings` | `{conversationId, startUtc, notes?}` | **201** | 409/422/404 con `{error:{code,message}, slots}` | `bookings/route.ts:26-58`; `agenda/http.ts:27-59` |
| `PATCH /api/bot/bookings` | `{conversationId, startUtc}` | **200** | igual | `bookings/route.ts:32-78` |
| `GET /api/bot/openapi.json` | — | 200 | — | `openapi.json/route.ts:11-13` |

- `availability` **no lee `agendaId`** (`availability/route.ts:66-98`) y **registra la oferta** (`:126-136`). Cancelar **no existe** por esta superficie (`bookings/route.ts:80-81`).
- **Contexto** (`context/route.ts:127-176`): `contact {id, name, identity, waIdentity, channel, phone, ficha}` (`:128-138`); `conversation {id, aiEnabled (IA y sin handoff), handoffAt, windowOpen, windowRemainingMs}` (`:139-156`); `lead {id, stageName, nextStages[]}` o `null` (`:157-159`, `nextStages` `:123-125`); `adOrigen {headline, body, sourceType, sourceUrl, hasCtwaClid, capturedAt}` o `null` (`:160-169`); `booking` solo con AGENDA (`:170-176`; forma `src/server/agenda/context.ts:47-58`, `:81-86`: `timezone, next, unresolved, lastClosed`). La búsqueda por identidad excluye conversaciones de prueba (`context/route.ts:86-97`).
- **No envía en el contexto:** `documents`, `sources`, `agent`, `knowledge`, `booking.agendas`. `llm` va en `/api/bot/profile`. Verificado por grep en `src/server/bot`, `src/app/api/bot`, `src/server/agenda/context.ts` y `docs/openapi.json`.
- **Perfil:** `role` y `tools` dentro de `profile` (`bot/profile.ts:29-37`); `kb` es **string** (`renderKb`, `:38`); `resources: []` (`:39`); `llm: {path:"/api/bot/llm", model}` o `null` (`:40`; `profile/route.ts:43-45`).
- **`nextStages`:** solo etapas abiertas posteriores a la actual (`stage.ts:32-40`). `resolverEtapa` acepta id, nombre exacto o nombre sin mayúsculas (`stage.ts:47-59`).
- **`handoff.reason`:** catálogo `cliente, modelo, error, ventana, hostilidad, sin_respuesta`; cualquier otro → `modelo` (`src/server/bot/handoff.ts:11-33`).

---

## 3. Lo que Nea soporta en `upstream/main`

**Recepción** (`app/dispatch.py`):
- `POST /vocero/dispatch` (`:128`). Firma HMAC hex sobre el cuerpo crudo, acepta `sha256=` (`:46-61`). Secreto vacío → rechaza todo (`:57-58`). En raíz el secreto es `CRM_BOT_API_KEY` (`app/config.py:74`, `:310-317`).
- Respuestas: firma inválida **401** (`:137-143`); JSON ilegible **400** (`:145-153`); despacho inválido **422** (`:158-173`: `dispatchId` ≤128, `conversation.id` ≤128, `contact.identity` string, `messages` de 1 a **100**); fallo al guardar **503** (`:174-178`); aceptado **200** `{"status":"ok"}` tras persistir (`:179-180`).
- Tope de cuerpo 2 MiB (`app/http_limits.py:4`).
- Campos leídos: `fileName`, `location`, `contacts`, `channel`, `prueba = conversation.test is True` (`dispatch.py:64-105`, `:76`).
- **Sin coalesce** (`dispatch.py:12-14`, `:330-332`).
- Dedup por `dsp:<dispatchId>` (`:256-263`) y por `wa_message_id` ya leído (`:269-303`). Con `relaunch ≥1` vuelve a contestar aunque todo esté leído (`:288-301`; `es_relanzamiento` `:342-345`).
- `humanAttention` se valida y se pasa al turno en **ambos modos** (`dispatch.py:336-338`; `app/atencion_humana.py:43-73`; `CAPACIDAD_ATENCION_HUMANA` `:25`; topes `:28-29`).
- Olvido: acuse tras guardar (`dispatch.py:155-156`, `:187-217`); borrado después (`:220-242`).

**Contestar — cliente raíz `CrmClient`** (`app/crm.py`; se usa cuando no hay `VOCERO_MODE=cloud` ni multi-org, `app/main.py:196-203`):
- Contexto `GET /api/bot/context` con `conversationId` si la identidad está registrada, si no `waIdentity` (`crm.py:211-231`, parámetros `:217-222`); 404 → `None` (`:224-225`).
- Enviar `POST /api/bot/messages` con **solo** `{conversationId, text}` (`crm.py:244-255`, cuerpo `:248-249`); exige **200** (`:252`). **No envía `dispatchId` ni `dropIfSuperseded`.**
- No existe `registrar_despacho` en `CrmClient`; `app/sender.py:74-78` lo llama solo si existe.
- Ficha, handoff, reset, typing, stage, media: `crm.py:257-268`, `:290-300`, `:456-463`, `:445-454` (timeout 8 s, `:451`), `:270-288`, `:465-482` (tope 16 MB `:470`; stream 30 s `:472`).
- Agenda: `availability` (`:302-366`), `POST bookings` acepta 200 o 201 (`:401-416`, `:413`), `PATCH` exige 200 (`:418-443`, `:440`). **No hay** `cancel_booking` ni `list_bookings`.
- Timeout HTTP por defecto **15 s** (`crm.py:188`).

**Contestar — cliente cloud `BrainsCrmClient`** (`app/crm_brains.py`; no se usa en raíz): `registrar_despacho` (`:133-145`), `registrar_envelope` que lee `capabilities` (`:147-152`), `dispatchId` y `dropIfSuperseded` en `send_message` (`:293-304`), `enviar_documento` (`:177-207`), `buscar_en_fuente` (`:160-175`), `list_bookings`/`cancel_booking` (`:209-223`), `agendaId` (`:443`, `:458-459`), `supports_agenda_v2` (`:111`, `:150`). Rutas: `/api/bot/*` → `/api/brains/*` (`:65-83`).

**Herramientas del modelo** (`app/tools.py`):
- `move_stage`: solo si `lead.nextStages` no está vacío (`:447-449`, `:459-461`; `app/turn.py:597`). Ejecuta `crm.move_stage` → `POST /api/bot/stage` (`tools.py:751-752`, `:785-790`; `crm.py:270-288`). Regla de prompt en `app/prompt.py:584-586`.
- `list_bookings` (`:745-746`) y `cancel_session` (`:747`) requieren `supports_agenda_v2`, solo posible en cloud. En raíz no se ofrecen.
- `recordatorios` solo con `supports_agenda_v2` (`app/turn.py:524`, `:1055`; `tools.py:1168`, `:1316`).
- `consultar_fuente`: requiere `sources` en el contexto (`tools.py:267`, `:763`); ejecuta `getattr(crm, "buscar_en_fuente")` (`:1398`). En raíz no existe.
- `enviar_documento`: requiere `documents` (`tools.py:346`, `:765`); sin `enviar_documento` en el cliente devuelve `error: "sin_documentos"` (`:1459-1465`). Topes: 2 documentos por turno (`:341`), 3 consultas de fuente (`:262`).

**Reglas de respuesta:**
- Documento no enviado: `afirma_documento_enviado` (`app/candados.py:98-133`); regla de prompt (`app/prompt.py:336-342`).
- Typing al empezar el turno (`app/turn.py:368-373`); renovación cada **20 s** (`turn.py:408`), tope **240 s** (`turn.py:410`); clase `_Escribiendo` (`:413-430`).
- Reintento de envío: 4 intentos, espera 1/2/4 s (`turn.py:1100`). Contexto: 3 intentos con 1 s (`turn.py:68-69`). Rondas de herramientas: 5 (`turn.py:63`).
- Timeout LLM: 45 s (`app/config.py:158-161`). Caché de perfil: TTL 300 s (`app/profile.py:30`).
- Modelo por el CRM: `RUTA_LLM_DEL_CRM = "/api/bot/llm"` (`app/llm.py:413`); base `crm_base_url + path` (`:478`).
- Fallo de turno → `post_handoff(..., "error")` (`app/dispatch_worker.py:21`).
- Cierres («gracias», «ok»): `app/cierres.py:7` declara gemelo de `cierres.ts`; no comparado.
- **Ensayo** (`app/ensayo.py:294-305`): solo multi-org; fuera de ella responde 404.
- La «red de seguridad» de `tests/test_red_de_seguridad.py` es la de fallos de turno de Nea, **no** la de 075 del CRM.

---

## 4. Qué NO soporta o difiere

### (a) Raíz vs cloud
- Raíz: `/api/bot/*`, `X-API-Key`/Bearer, firma con `BOT_API_KEY`. Nea raíz: `CrmClient`, `CRM_BOT_API_KEY` (`app/config.py:74`).
- Cloud: `/api/brains/*`, `CRM_BRAIN_SECRET`, `VOCERO_MODE=cloud` (`app/config.py:199-223`, `:300-307`). FerryChat raíz no tiene `/api/brains`.
- Nea elige modo con `cloud_mode` (`config.py:300-307`) y `multi_org` (`config.py:289-297`).

### (b) Campos que el CRM raíz no manda y Nea cloud sí usa
- Contexto: `documents`, `sources`, `agent.coordinationFollowupEnabled`, `knowledge` en formato pregunta-respuesta, `llm` dentro del contexto, `booking.agendas`, `contextVersion` (`crm_brains.py:243`, `:254`, `:549-566`).
- Despacho: `brainGeneration`, `expiresAt` (Nea valida `expiresAt` solo si viene, `dispatch.py:165-168`).
- Agenda v2: `selectionToken`, `idempotencyKey`, `reminderConsent`, `additional` (`crm_brains.py:497-512`).

### (c) 080 pedidos e inventario
- **Sin integración con el bot.** Grep sin resultados en `src/server/bot`, `src/app/api/bot`, `src/server/brains`, `src/server/dispatch`, `src/server/lab` y `docs/openapi.json`.
- Lo que hay: migraciones `0033` (`inventory_item`, `inventory_movement`, `customer_order`, `customer_order_line`), `0034` (`order_status_event`), `0035` (`inventory_import_backup`), solo en A2; bandera `PEDIDOS` (`src/lib/env.ts`).
- Coincide con `demo/issue-2/ANALISIS.md:54`: «El catálogo… sigue siendo del cerebro».

### (d) Demos y clientes
- `docs/clientes/README.md:26-38`: cargar o cambiar cliente con `scripts/cargar-cliente.mjs` y `cambiar-cliente.mjs`; «el agente toma el cambio en ≤5 minutos (TTL del perfil) o al reiniciar Nea». Coincide con el TTL de 300 s (`app/profile.py:30`).
- Sin código de Nea atado a un nombre de cliente.

### (e) Simulador 069 y MCP `probar_agente`
- Simulador del Laboratorio (`src/server/lab/simular.ts`): sin despacho activo devuelve `sin_cerebro` (`:64-70`). Importa `encolarDespacho` vía `runner` (`simular.ts:6`; `src/server/lab/runner.ts:9`); el comentario dice que cada línea se despacha sin ventana (`runner.ts:25-29`). **Usa despacho real; no usa `ensayo` de Nea** (que en raíz da 404).
- `probar_agente` es una guía de MCP (`src/server/mcp/guia-probar.ts:1-10`); advierte del coste del proveedor (`:25`). `simulate_conversation` está en `scripts/e2e-api-mcp.mjs:19-23`.

### (f) Rebrand
- Nea: **0** coincidencias de `ferrychat` o `belochat` (sin distinguir mayúsculas) en `app/`, `scripts/`, `README.md`, `CHANGELOG.md`, `.env.example`.
- Nea: **82** coincidencias de `vocero` en `app/` (`git grep -c`), en módulos, rutas y cabeceras (`dispatch.py:128` `/vocero/dispatch`; `:139` `x-vocero-signature`).
- Variables Nea (`.env.example`): `CRM_BASE_URL`, `CRM_BOT_API_KEY`, `VOCERO_MODE`, `CRM_BRAIN_SECRET`, `CRM_ORGANIZATION`.
- Variables FerryChat (`src/lib/env.ts:73`, `:81`, `:87`): `BOT_API_KEY`, `BRAIN_HEALTH_URL`, `BRAIN_DISPATCH_URL`. Ejemplo de URL: `http://nea:8000/vocero/dispatch` (`src/server/brains/config.ts:13`).
- Cabeceras: `x-vocero-*` en ambos (`contract.ts:352-356`; `dispatch.py:139`).
- `scripts/e2e_contra_raiz.py` (docstring `:1-25`) pide `--crm-dir ../vocero-crm`.
- FerryChat: `docs/openapi.json` `info.title` = «FerryChat — API de servicio del cerebro».

### (g) Tiempos
| Concepto | FerryChat | Nea |
|---|---|---|
| Espera de ráfaga normal | `AGENT_COALESCE_MS` = 6000 (`src/lib/env.ts:62`) | Sin coalesce (`dispatch.py:12-14`) |
| Espera de ráfaga «abierta» | `AGENT_COALESCE_LARGO_MS` = 8000 (`env.ts:65`); `ventanaLargaMs = max` (`outbox.ts:39-41`) | — |
| Recomendación del propio CHANGELOG | «bajar `AGENT_COALESCE_MS` a 3–4 s» (`CHANGELOG.md:22-30`, sección 2.12.0) | — |
| Espera al 2xx | 20 000 ms (`deliver.ts:31`) | Ack inmediato (`dispatch.py:174-180`) |
| Red de seguridad | `RED_DE_SEGURIDAD_MS` = 60000 (`env.ts:69`); espera 10 min (`red-de-seguridad.ts:40`) | — |
| Indicador «escribiendo…» | «dura hasta ~25 s» (`src/app/api/bot/typing/route.ts:16-18`) | renueva cada 20 s, tope 240 s (`turn.py:408-410`) |
| Timeout HTTP | — | 15 s (`crm.py:188`); typing 8 s (`:451`) |
| Timeout proxy LLM | 120 000 ms (`llm-proxy.ts:26`); ruta `maxDuration = 300` (`llm/[...ruta]/route.ts:7`) | LLM 45 s (`config.py:158-161`) |
| Documento / fuente (cloud) | — | 30 s / 5 s (`crm_brains.py:45`, `:48`) |

### (h) 079 búsqueda de mensajes
- Un solo importador: `src/app/api/conversations/search-messages/route.ts:3` → `src/server/inbox/buscar-mensajes.ts`. Sin importaciones desde `bot`, `brains`, `dispatch` o `lab`.
- Sin migración (`CHANGELOG.md:22-27`: 2.12.0, «sin migración»). **(inferencia)** sin efecto en el contrato.

---

## 5. Pruebas existentes relevantes

**Nea** (`tests/`, pytest + respx; `AGENTS.md:14`, `:124`):
- `test_despacho_raiz.py` (250 líneas): firma gemela, cuerpo gemelo firmado con la llave del bot, 401 por firma, sin llave no entra nada, contexto por conversación, mensaje repetido en dos despachos se lee una vez, CRM caído → humano, 503 del webhook, Laboratorio sin seguimiento. Docstring: cuerpo copiado de `tests/unit/despacho-contrato.test.ts` (`:1-8`).
- `test_despacho_superado.py` (163): capacidad, cuerpo con `dropIfSuperseded`, 409 gemelo, **«la raíz no conoce el campo y no lo recibe»**.
- `test_atencion_humana.py` (156): campo gemelo, nota, topes, prompt idéntico sin campo.
- `test_candados.py` (199): promesas, citas, enlaces, `afirma_documento_enviado`.
- `test_documentos.py` (304) y `test_fuentes.py` (300): **cloud** (`BrainsCrmClient`).
- `test_mover_etapa.py` (163): `nextStages`, rechazo vuelve al modelo, herramienta apagada.
- `test_olvido.py` (339): firma gemela, borrado, reintento idempotente.
- `test_texto_del_anuncio.py` (116): texto del anuncio, acotado (valor 600 según `CHANGELOG.md:18-20`).
- `test_handoff_reason.py` (40), `test_dispatch_durable.py` (99), `test_ensayo.py` (204; «fuera de multi-org no existe»), `test_citas_en_contexto.py` (196), `test_cloud_mode.py` (586).
- `test_red_de_seguridad.py` (283): red de seguridad propia de Nea (fallo de turno → humano).

**FerryChat** (`tests/unit/`, `package.json:18` `vitest run`; **no ejecutadas**): `despacho-contrato`, `olvido-contrato`, `atencion-humana-contrato`, `una-respuesta-contrato`, `red-de-seguridad`, `ventana-rafaga`, `bot-context-bsuid`, `bot-etapa`, `bot-gateway`, `bot-llm-proxy`, `bot-profile`, `bot-availability-date`, `despacho-config`, `brain-status`, `openapi`, `mcp`, `env-brain-health`, `stage-history-guard`.

**E2E FerryChat** (`package.json:19-36`):
- `scripts/e2e-despacho.mjs`: app viva con `WA_MOCK_ENABLED=true`, `BRAIN_DISPATCH_URL=http://127.0.0.1:3261/vocero/dispatch`, `AGENT_COALESCE_MS=1500`, `BOT_API_KEY`; cerebro falso de `scripts/lib/cerebro-falso.mjs` (`:1-31`).
- `scripts/e2e-api-mcp.mjs` (`package.json:27`): API v1, MCP y OAuth (`:1-30`).
- También `e2e-rafaga`, `e2e-una-respuesta`, `e2e-la-ia-vuelve`, `e2e-esperando`, `e2e-buscar-mensajes`, `e2e-pedidos`.

**E2E Nea:** `scripts/e2e_contra_raiz.py` (`:1-25`): levanta CRM (`next dev`) y Nea (uvicorn), requiere Postgres y llave de modelo; sale 0/1/2.

---

## 6. Riesgos de compatibilidad (hechos observables)

1. **Firma y orden de claves.** FerryChat firma el JSON que envía (`deliver.ts:302-313`); Nea verifica HMAC hex sobre el cuerpo crudo (`dispatch.py:59-61`). Cualquier re-serialización rompe la firma. Ambos lados tienen prueba gemela con cuerpo fijado.
2. **Secreto.** `BOT_API_KEY` (FerryChat, `config.ts:16`) debe ser igual a `CRM_BOT_API_KEY` (Nea, `config.py:74`). Si no coinciden, Nea responde **401** (`dispatch.py:142-143`) y FerryChat **no reintenta** (`contract.ts:409-413`) y pasa la conversación a humano con `error` (`outbox.ts:450`).
3. **400 y 422 de Nea no se reintentan** en FerryChat (`contract.ts:409-413`): `messages` vacío, más de 100 mensajes, `dispatchId` >128, `identity` no string. **(inferencia)** FerryChat acota la ráfaga a 20 recientes más «debidos» (`deliver.ts:34`, `:137-171`); no hay un tope explícito inferior a 100.
4. **`handoff.reason`.** FerryChat acepta `sin_respuesta` (`bot/handoff.ts:23`) y normaliza el resto a `modelo` (`:28-32`). Nea raíz normaliza con `canonical_handoff_reason` (`crm.py:169-179`): `sin_respuesta` y `sin_credencial` **pasan a `modelo`** (no entran en `HANDOFF_REASONS`, `crm.py:166`). Nea cloud sí envía `sin_respuesta` y `sin_credencial` (`crm_brains.py:61`, `:319-323`). En raíz Nea nunca envía `sin_respuesta` (grep). La red de FerryChat guarda `sin_respuesta` directamente en la base (`red-de-seguridad.ts:275`), sin pasar por la API.
5. **404 vacío vs sobre de error.** FerryChat: agenda apagada = 404 **sin cuerpo** (`flag.ts:49-51`); el resto de 404 llevan sobre `{error:{code}}` (`api.ts:10`). Nea: `_agenda_apagada` = 404 sin JSON (`crm.py:146`). Si FerryChat devolviera JSON en el 404 de agenda apagada, Nea leería «encendida» **(inferencia)**.
6. **Identidad.** `contact.identity` = `contact.waIdentity` (`context/route.ts:132-134`; `contract.ts:78`). Puede ser `bsuid:`, `ig:`, `fb:`, `tt:` o teléfono (`specs/021-despacho-estandar/contracts/despacho.md`). Nea usa el valor **tal cual** del despacho (`dispatch.py:71`, `:254`) y lo registra (`crm.py:201-203`); el módulo `canonical_identity` (`config.py:15`) no aparece en `dispatch.py`.
7. **`dispatch_superado` no lo usa Nea raíz** (`crm.py:244-255`). **(inferencia)** dos despachos seguidos pueden producir dos respuestas en raíz; el test de Nea lo fija del lado Nea.
8. **Relanzamiento.** Fila nueva con `dispatchId` nuevo (`outbox.ts:85`), así que `dsp:` no la descarta (`dispatch.py:259-263`). Los mensajes ya leídos no bloquean si `relaunch ≥1` (`dispatch.py:288-301`).
9. **Longitudes y topes:**
   - Texto saliente 4096 caracteres (`bot/respuesta.ts:17`; `channels/capabilities.ts:89`, `:198-200`).
   - Instagram: 1000 bytes y texto plano (`capabilities.ts:96-105`).
   - Adjunto 16 MB (`media/route.ts:17`; `crm.py:470`).
   - `humanAttention`: 20 mensajes y 500 caracteres en ambos (`atencion-humana.ts:27-29` ↔ `atencion_humana.py:28-29`).
   - Cuerpo de despacho en Nea: 2 MiB (`http_limits.py:4`).
10. **Códigos exactos que Nea raíz exige.** 200 en `messages` (`crm.py:252`), `ficha` (`:265`), `handoff` (`:299`), `typing` (`:453`), `reset` (`:462`), `stage` (`:285`), `PATCH bookings` (`:440`); 200 o 201 en `POST bookings` (`:413`). FerryChat devuelve 200 en todos esos casos (`messages/route.ts:103,113`; `ficha/route.ts:54`; `handoff/route.ts:72`; `typing/route.ts:48-61`; `reset/route.ts:96`; `stage/route.ts:47`; `bookings/route.ts:54,74`). Cambiar a 201 o 204 sería leído como error por Nea raíz.
11. **Ensayo.** Nea raíz no tiene `ensayo` (`ensayo.py:303-305`). El simulador de FerryChat depende de su despacho real (`simular.ts:64-70`).
12. **Olvido.** FerryChat espera acuse 2xx en 8 s, sin reintento (`deliver.ts:346`, `:359-400`). Nea responde tras encolar (`dispatch.py:187-217`).
13. **`mediaId` social.** `ma_…` (`contract.ts:160-164`); Nea lo pide por `GET /api/bot/media/{id}` (`crm.py:183`, `:465-482`). FerryChat acepta el formato (`media/route.ts:20`, `:50`).
14. **`lead.nextStages` vacío** oculta `move_stage` en Nea (`tools.py:459-461`). FerryChat devuelve `lead: null` si no hay lead (`context/route.ts:157-159`); `nextStages` vive dentro de `lead`.

---

## 7. No verificado

- No se ejecutó ningún test (pytest, vitest ni E2E).
- Comando exacto de pytest de Nea (no se leyó `tests.yml` ni `requirements-dev.txt`).
- Efecto de `InboundMessage.prueba` en Nea: campo en `app/state.py:139-142`, poblado en `dispatch.py:76,102`; no se encontró lectura en `turn.py`, `tools.py` ni `sender.py`. No se buscó en el resto de `app/`.
- `simular.ts` desde la línea 110 y `runner.ts` (`turnoPorDespacho`): solo se leyó hasta la línea 110.
- Motivo de `pasarAHumano`: se confirmó `handoffReason: "error"` (`outbox.ts:450`); la firma completa de la función no se leyó.
- La afirmación de FerryChat sobre los tiempos de Nea (`red-de-seguridad.ts:35-38`: «Nea descarta a los 5 min y corta a los 4») no se verificó en Nea.
- Interacción del timeout del proxy (120 s, `llm-proxy.ts:26`) con el de Nea (45 s): valores leídos, no probados.
- `scripts/lib/cerebro-falso.mjs`: existe; contenido no leído. `docs/clientes/*.md` y `scripts/cargar-cliente.mjs`/`cambiar-cliente.mjs`: no leídos; existencia de los scripts no comprobada.
- `app/atencion_humana.py` desde la línea 90 (`nota_atencion_humana`): no leído.
- Uso de `capabilities` en Nea raíz: solo se leyó `crm_brains.py:147-152`.
- Formatos de id (`dispatch_…`, `msg_…`): solo `newId("dispatch")` (`outbox.ts:85`).
- `openapi.json`: rutas y códigos leídos por script; no validado contra `tests/unit/openapi.test.ts`.
- Texto mayor a 4096 en canal Meta: no probado.
- Manejo aguas arriba en Nea de `window_closed` (`crm.py:250-251`): no leído en `turn.py`.
