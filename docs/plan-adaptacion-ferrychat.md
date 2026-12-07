# Plan de adaptación: Nea (`1f79ca7`) ↔ FerryChat raíz 2.12.2

Solo análisis; no se editó código ni se commiteó. Rutas: `N:` = `/Users/cgarcia/Repos/Solvia/nea-agent`, `F:` = rama `issue-2-demo-local` de FerryChat (el contrato es idéntico al de `main` 2.12.2 según el dossier `docs/dossier-adaptacion-2.md:15`).

## 0. Verificación previa (lo que comprobé yo, y lo que corrige al dossier)

- **Git de Nea:** `main`, `upstream/main` y `sync/upstream` = `1f79ca7`; `rev-list --left-right --count main...upstream/main` = `0 0`. El «ahead 43» de `git branch -vv` es contra `origin/main` (el fork). Antes del sync `upstream/main` sí iba por delante; hoy el dossier (`dossier:13`) es correcto *solo* en el estado post-sync. Hay cambios sin commitear que no son de código: `.github/workflows/tests.yml` (añade `sync/upstream` al push) y untracked `docs/*.md`, `scripts/sync-upstream.mjs`.
- **pytest Nea:** `.venv/bin/python -m pytest -q` → **2 failed, 697 passed, 30 skipped (34 s)**. Los 30 skipped son `tests/test_pg_store.py` (necesitan `TEST_DATABASE_URL`, README:436), o sea la cola durable real **no** se ejercitó aquí.
  - `test_pdf_parser_isolated_valid_and_corrupt` (`tests/test_dispatch_durable.py:98`): **no es pypdf** (6.21.4 = `requirements.txt:13`, el mismo que en CI). El subproceso muere antes de leer el PDF: `app/pdf_extract.py:10` hace `resource.setrlimit(RLIMIT_AS, 256 MiB)` y en macOS lanza `ValueError: current limit exceeds maximum limit` (reproducido a mano; `rc=1`). `_pdf_text` convierte `returncode != 0` en `None` (`app/media.py:137-138`) y el test espera `""`. El guard es `!= "win32"` (`pdf_extract.py:9`) pero el comentario dice «Production runs Linux» (`:8`). Falla solo en Darwin.
  - `test_los_dos_ajustes_vienen_encendidos` (`tests/test_velocidad.py:38`): `Settings()` lee `N:.env` (`app/config.py:60`) y `N:.env:15` trae `LLM_PROVIDER_SORT=` vacío, que gana al default `"throughput"` (`config.py:145-147`). Vacío = «decide OpenRouter» es semántica **documentada** (`config.py:140-143`, `.env.example:99-101`). `.env` está ignorado por git, así que en CI pasa. El test no es hermético; `tests/conftest.py:84` ya usa `Settings(_env_file=None)`.
- **Correcciones al dossier:**
  1. `dossier:231` dice que no se halló lectura de `InboundMessage.prueba`. Sí se lee: `app/turn.py:278-283` (salta la allowlist) y `:751` (no programa seguimiento); test `tests/test_despacho_raiz.py:226-234`.
  2. `dossier:234` («Nea descarta a los 5 min y corta a los 4»): solo se confirma el corte a 240 s (`app/dispatch_worker.py` `asyncio.timeout(240)`). El «5 min» no aparece: FerryChat raíz **no** manda `expiresAt` (`contract.ts:172-225`) y Nea solo lo valida si viene (`dispatch.py:165-168`).
  3. `dossier:211` (inferencia 7) queda **confirmada** y es el hallazgo principal (ver P0-1). Además el docstring de `tests/test_despacho_superado.py:93-94` («el raíz no sabe de despachos superados») está obsoleto: FerryChat 2.10 lo implementa (`F:src/app/api/bot/messages/route.ts:64-92`) y su OpenAPI cita ese mismo test de Nea como gemelo (`F:docs/openapi.json:33`).
  4. `F:CHANGELOG.md:28` dice «Nea no tiene que cambiar» (2.12.0): cierto para 078 (la ventana es del CRM), falso para 075 (la raíz no es idempotente por turno).
- **Contract tests FerryChat** (los corrí): `pnpm vitest run tests/unit/{despacho-contrato,una-respuesta-contrato,atencion-humana-contrato,openapi}.test.ts` → 4 archivos, 57 tests verdes.
- **Entorno local de demo (hallazgo propio):** hash de `N:.env CRM_BOT_API_KEY` ≠ hash de `F:.env BOT_API_KEY` (prefijos `180f3373` vs `54117cbf`; sin imprimir secretos); `N:.env CRM_BASE_URL=http://localhost:3200` vs `F:.env APP_BASE_URL=http://localhost:3300`; `F:.env` no define `BRAIN_DISPATCH_URL`. Con eso, hoy la demo local daría 401 → traspaso `error` (ver P1-3).

## 1. Resumen ejecutivo

- El sync ya trae todo lo de upstream que importa a la raíz: 075 `relaunch` (`dispatch.py:288-301`, `:342-345`), 076 `humanAttention` en ambos modos (`dispatch.py:336-338`, `atencion_humana.py:25,43-73`), nota de anuncio ilegible y texto del anuncio, `unavailable` (`turn.py` NOTA_*), `move_stage`, y en **cloud** documentos, fuentes, agenda multi-profesional y ensayo.
- 078 (coalesce adaptativo, «escribiendo…» al encolar), 079 (buscador), 080 (inventario/pedidos), seeds y demos de clientes **no requieren cambios en Nea**: son del CRM, sin importadores desde `bot/brains/dispatch/lab` (`dossier:138,173`), y el catálogo sigue siendo del cerebro (`F:demo/issue-2/ANALISIS.md:54`).
- Lo que falta de verdad para operar contra FerryChat raíz:
  1. **P0** `CrmClient` no manda `dispatchId` ni `dropIfSuperseded` (`app/crm.py:244-255`), así que con una ráfaga que llega mientras Nea piensa salen **dos respuestas** que se pisan. FerryChat ya sabe callar la primera con `409 dispatch_superado`; Nea raíz nunca lo pide.
  2. **P1** `sin_respuesta` se aplana a `modelo` en raíz aunque FerryChat ya lo acepta (`crm.py:166`).
  3. **P1** Un secreto distinto entre `BOT_API_KEY` y `CRM_BOT_API_KEY` es silencioso en Nea (solo `logger.warning`, `dispatch.py:142`); `/health` no lo refleja.
  4. **P2** Dos tests rojos solo en este entorno (no hay bug de producción), higiene de rebrand y documentación de tiempos.
- No hay cambios de FerryChat necesarios. Superficie de código de Nea a tocar: `app/crm.py` (+ tests); opcional `app/dispatch.py`/`app/main.py` (diagnóstico).

## 2. Backlog priorizado

### P0-1 `dispatch_superado` en raíz (una respuesta por ráfaga)

- **Síntoma.** Cliente manda «hola», Nea piensa 8-20 s, el cliente manda «¿tienen taladros?». FerryChat encola un 2.º despacho con TODA la ráfaga (`F:src/server/dispatch/outbox.ts:214-236` define «superado»: despacho posterior en `pendiente|en_vuelo|entregado`). Nea contesta el 1.º turno por `CrmClient.send_message` con body `{conversationId,text}` (`crm.py:244-249`); el CRM no puede rechazarlo (`messages/route.ts:86` exige `pideCallarSiSuperado`, es decir `dispatchId` **y** `dropIfSuperseded:true`; `F:src/server/bot/respuesta.ts` `pideCallarSiSuperado`). Luego el 2.º despacho lee solo lo nuevo (`dispatch.py:269-303`) y contesta otra vez → dos mensajes seguidos.
- **Causa raíz.** El ciclo de capacidades solo existe en `BrainsCrmClient` (`crm_brains.py:54,113,133-152,293-304`). `dispatch.py:322-328` ya llama `registrar_despacho`/`registrar_envelope` con `getattr`, pero `CrmClient` no los define (el dossier lo vio: `dossier:98`). FerryChat anuncia `["dispatch_superado","atencion_humana"]` siempre (`F:contract.ts:123-135`, `deliver.ts:283`).
- **Qué toca y qué NO.**
  - `app/crm.py` **(único archivo de producción)**:
    - Mover/duplicar constantes `CAPACIDAD_SUPERADO="dispatch_superado"` y `DESPACHO_SUPERADO` a `crm.py` y que `crm_brains.py:54-55` las importe de ahí (evita import circular; `crm_brains` ya importa de `crm`, `:30`). Los tests importan `CAPACIDAD_SUPERADO` de `app.crm_brains` (`test_despacho_superado.py:22`): se conserva el reexport.
    - `CrmClient.__init__` (`:184-199`): `self._despachos: dict[str,str]={}` y `self.supports_superado=False`.
    - `registrar_despacho(conversation_id, dispatch_id)` y `despacho_de(conversation_id)` idénticos a `crm_brains.py:133-145,230-232`.
    - `registrar_envelope(conversation_id, payload)`: **solo** `self.supports_superado = CAPACIDAD_SUPERADO in (payload.get("capabilities") or [])`. No tocar `supports_agenda_v2`/`supports_coordination` (deben seguir inexistentes en raíz: `turn.py:524,1055`, `tools.py:745-747,1168` los usan con `getattr(..., False)`).
    - `send_message` (`:244-255`): construir el cuerpo en el orden `dispatchId, conversationId, text, dropIfSuperseded` **solo si** hay despacho registrado (si no, `{conversationId,text}` como hoy; `dropIfSuperseded:true` solo con `supports_superado`). Gemelo exacto: `tests/test_despacho_superado.py:28-31`. Mantener `409 → CrmConflict(_conflict_code(resp))` (`:250-251`; `_conflict_code` ya lee el sobre anidado, `:102-115`).
    - Degradación defensiva: si el CRM contesta `404 dispatch_desconocido` o `422 conversacion_no_corresponde` (OpenAPI `F:docs/openapi.json:33`, `messages/route.ts:70-79`), reenviar **una vez** sin `dispatchId`/`dropIfSuperseded` y registrar `warning`. Sin esto, hoy esos códigos serían `CrmError` → 4 reintentos (`turn.py:1126-1131`) → `pending_send` → hasta 24 h → traspaso `error` (`sender.py:57-64`).
  - `app/turn.py`: **sin cambios**. `_send_estado` ya devuelve `"superado"` (`:1118-1120`) y los dos caminos lo tratan: calla sin guardar ni traspasar (`:676-678`, `:717-727`). `app/sender.py`: **sin cambios**; ya registra el despacho de la fila (`:74-76`) y trata `CrmConflict` como «abandonado, silencio» (`:79-87`), correcto para un reintento diferido superado. `app/dispatch.py`: sin cambios (`:322-328`).
  - Tests: reemplazar `test_la_raiz_no_conoce_el_campo_y_no_lo_recibe` (`test_despacho_superado.py:91-101`) por (a) raíz sin despacho registrado → cuerpo `{conversationId,text}` byte a byte (compat con CRM <2.10), (b) raíz con `capabilities` + despacho → `CUERPO_GEMELO` y mismo orden de claves, (c) 409 gemelo → `CrmConflict.code=="dispatch_superado"`, (d) 404 `dispatch_desconocido` → reenvío sin campos, (e) un test de turno con `CrmClient` real + `respx` que copie `test_superado_calla_sin_handoff_…` (`:131-162`) usando `/api/bot/messages`. Actualizar el docstring obsoleto (`:93-94`) y `crm.py:6`.
- **Compatibilidad.** CRM raíz < 2.10 no anuncia la capacidad → `registrar_envelope` deja `supports_superado=False` → cuerpo actual (sin `dispatchId` no se hace nada: `route.ts:68`). Mandar `dispatchId` sin `dropIfSuperseded` es aceptado por 2.10+ (valida pertenencia, `route.ts:68-79`), pero ahí la 404/422 es el riesgo: se cubre con la degradación. No se rompe: firma (el cambio es solo saliente), orden de claves del despacho, códigos 200 (`crm.py:252` sigue exigiendo 200), `handoff.reason`.
- **Riesgos y mitigación.**
  - *Seguimiento tardío* (`followup.py:176`, sin despacho) reutiliza el último `dispatchId` de la conversación. Es inocuo: solo da 409 si ya existe un despacho posterior, que es justo cuando el seguimiento no debe salir. Se prueba (ver pruebas).
  - *Consumo en serie*: `dispatch_worker.drain_one` procesa un despacho a la vez (`:21-53`), así `_despachos[conv]` no se pisa entre dsp_1 y dsp_2 mientras el 1.º piensa. Si alguien paraleliza el worker, este diseño falla: dejar comentario y test con dos despachos.
  - *Falso silencio*: un `dispatch_superado` espurio dejaría al cliente sin respuesta. Lo cubre la red de seguridad del CRM (`relaunch` tras 10 min, `F:red-de-seguridad.ts:40`) y Nea ya contesta relanzamientos aunque estén leídos (`dispatch.py:288-301`).
- **Prueba que lo demuestra.** pytest nuevo (arriba) + E2E `e2e_contra_raiz.py` con un escenario «mensaje mientras piensa» (hoy no verificado; ver §4) + `F:scripts/e2e-una-respuesta.mjs` (solo cubre el lado CRM con cerebro falso).

### P1-2 `handoff.reason = sin_respuesta` en raíz

- **Síntoma.** Cuando el candado falla dos veces (`turn.py:679-681`) Nea manda `sin_respuesta`; en raíz sale como `modelo` («el agente decidió escalar») porque `HANDOFF_REASONS` no lo incluye (`crm.py:166,169-179`). FerryChat ya lo guarda y lo rotula (`F:src/server/bot/handoff.ts:11-33`, `lib/eventos-hilo.ts`).
- **Causa.** El catálogo de Nea raíz es el de 2.0; cloud lo amplía con `MOTIVOS_CLOUD` (`crm_brains.py:61`).
- **Cambio.** `crm.py:166`: añadir `"sin_respuesta"` a `HANDOFF_REASONS`. **No** añadir `sin_credencial`: solo se usa en multi-org (`dispatch.py:403`), y FerryChat lo aplanaría a `modelo` (`handoff.ts:28-32`). Actualizar `tests/test_handoff_reason.py:16-18` (añadir `sin_respuesta` a canónicos).
- **Compatibilidad.** CRM <2.10 normaliza cualquier motivo desconocido a `modelo` en servidor (`toHandoffReason`), así que no hay 422. `BrainsCrmClient.post_handoff` (`crm_brains.py:319-330`) sigue igual.
- **Riesgo.** Mínimo; solo cambia una etiqueta visible en la bandeja y en Resultados (`F:src/lib/analytics.ts`).
- **Prueba.** `pytest tests/test_handoff_reason.py tests/test_despacho_raiz.py`.

### P1-3 Diagnóstico de secretos (`BOT_API_KEY` ≠ `CRM_BOT_API_KEY`)

- **Síntoma.** Firma inválida → Nea 401 (`dispatch.py:137-143`); FerryChat no reintenta un 4xx (`F:contract.ts:400-414`) y traspasa con `error` (`F:worker.ts:251-254`, `outbox.ts:450`). En la bandeja se ve «error», en Nea una línea de warning sin pista. Pasa hoy en la demo local (§0).
- **Causa.** Nea no puede saber el secreto remoto, pero sí detectar el patrón y exponerlo.
- **Cambios baratos (todos opcionales entre sí).**
  1. `app/main.py` (arranque, cerca de `:190-203`): si `not cloud_mode` y `len(crm_bot_api_key) < 16`, `logger.error` claro (FerryChat exige ≥16: `F:src/server/brains/config.ts:16`). Hoy un secreto vacío rechaza todo en silencio (`dispatch.py:57-58`).
  2. `app/dispatch.py:142`: en el warning de firma inválida, indicar si faltaba cabecera o no coincidía y el mensaje «compara BOT_API_KEY del CRM con CRM_BOT_API_KEY de Nea». Sin imprimir ningún valor.
  3. Espejo de `webhook_meta_ultimo` (`main.py:295-322`): `ctx.firma_invalida_ultimo` y exponerlo en `/health` como `despacho.firmaInvalidaUltimoEn`. El CRM lee `/health` (`BRAIN_HEALTH_URL`), pero el contrato de FerryChat ignora llaves extra, así que es aditivo.
- **Compat.** `/health` solo gana una llave; el código HTTP sigue decidido por la base (`main.py:299-302`).
- **Prueba.** pytest: 401 con firma mala actualiza el campo; `/health` lo muestra; secreto corto loguea. Manual: invertir una letra en `CRM_BOT_API_KEY` y ver el 401 y el handoff.

### P1-4 Mensajes del Laboratorio / `prueba`: sin cambios, con un guardarraíl documentado

- Hoy `prueba` ya apaga la allowlist (`turn.py:278-283`) y el seguimiento (`:751`). El typing del CRM en prueba responde 200 `{ok:false,reason:"sandbox"}` (`F:typing/route.ts:47-50`), que `crm.py:451-453` acepta. FerryChat guarda la respuesta de prueba sin enviarla (`messages/route.ts:97-104`).
- **Descartado como cambio**: la red de seguridad de Nea (`tests/test_red_de_seguridad.py`) es la de fallo de turno, no la 075; el CRM ya excluye pruebas del `relaunch` (`F:docs/openapi.json:203`). **Pendiente de verificar** (no hay prueba): que el candado de «traspaso» (`turn.py:679-681`) no llame `post_handoff` real en `prueba=True`; el CRM lo atiende (`handoff` sobre `is_test`), pero hay que confirmar que no ensucia el Laboratorio. Test sugerido en `tests/test_despacho_raiz.py`.

### P2-5 Timeouts y 078 (solo documentar, un ajuste opcional)

- Tiempos reales: ACK de Nea inmediato tras persistir (`dispatch.py:174-180`) frente a 20 s de espera de FerryChat (`F:deliver.ts:31`); coalesce 6 s / 8 s (`F:env.ts:62,65`); LLM 45 s (`config.py:158-161`); typing «~25 s» del CRM (`F:typing/route.ts:16-18`) contra renovación de Nea cada 20 s hasta 240 s (`turn.py:408-410`) y corte del worker a 240 s. Son compatibles: Nea renueva antes de que expire el indicador. El `typing` del turno (`turn.py:368-373`) duplica el que 078 manda al encolar; es inocuo (best-effort).
- **Acción.** Documentar en README/`docs` de demo: `AGENT_COALESCE_MS=3000-4000` (`F:CHANGELOG.md:27-30,40`). Con 075 resuelto (P0-1), el coalesce ya no es la única defensa contra la doble respuesta. **Sin cambio de código.**
- **Observación.** El consumidor es único y serial (`dispatch_worker.py:62-72`); con dos clientes simultáneos en la demo, el segundo espera al turno del primero (hasta 240 s). Aceptable para piloto; anotar como límite conocido.

### P2-6 Variables de entorno vacías (`LLM_PROVIDER_SORT=`)

- **Decisión: no cambiar `app/config.py`.** Vacío = «sin sort» es el contrato documentado (`config.py:140-143`, `.env.example:99-101`) y `LLM_MODEL=`/`LLM_BASE_URL=` vacíos (`N:.env:11-12`) dependen de que vacío signifique «no puesto». Tratar vacío como ausente cambiaría el comportamiento de despliegues existentes.
- **Cambio.** Test hermético: `tests/test_velocidad.py:36-38` → `Settings(_env_file=None)` (como `conftest.py:84`). Y poner `LLM_PROVIDER_SORT=throughput` en `N:.env` local (no versionado; lo decide el dueño del entorno).
- **Prueba.** `.venv/bin/python -m pytest -q tests/test_velocidad.py`.

### P2-7 Test del parser de PDF (no es pypdf)

- **Cambio de código, no de test:** `app/pdf_extract.py:9` → aplicar `setrlimit` solo si `sys.platform.startswith("linux")` (RLIMIT_AS no es fiable en Darwin) o envolver `RLIMIT_AS` en `try/except (ValueError, OSError)`. Mantener `RLIMIT_CPU` y `RLIMIT_FSIZE` (también requieren validar en macOS; probar).
- **Por qué no cambiar el test.** Esperar `""` para un PDF válido sin texto y `None` para uno corrupto es el contrato (`media.py:123-139`); el `None` actual enmascara un fallo de sandbox. En macOS dev, hoy **ninguna** lectura de PDF funciona.
- **Riesgo.** Debilita el aislamiento solo fuera de Linux; la imagen de producción es Linux (`pdf_extract.py:8`). Prueba: `pytest tests/test_dispatch_durable.py` en macOS y en el contenedor/CI.

### P2-8 Rebrand: alcance mínimo seguro

- Hechos: 83 apariciones de `vocero` (case-insensitive) en 11 archivos de `app/`; 34 de ellas son `vocero-crm`/`vocerocrm-cloud` en comentarios. Cero `ferrychat`/`belochat` en `app/`, `README.md`, `.env.example`, `scripts/`.
- **Contrato intocable (no renombrar):** ruta `POST /vocero/dispatch` (`dispatch.py:128`; URL de ejemplo en `F:brains/config.ts:13`), cabecera `x-vocero-signature` (`dispatch.py:139`, `ensayo.py:307`; FerryChat `contract.ts:352-356`), `VOCERO_MODE`/`vocero_mode` (`config.py:218,307`, `.env.example:197`), y los tests gemelos. FerryChat también usa `x-vocero-*` y OpenAPI, así que no hay rename unilateral.
- **Cosmético seguro (opcional, P2):** README/`.env.example`/docs que dicen «Vocero» como nombre del CRM → «FerryChat (CRM raíz)», conservando «Vocero Cloud» para la edición cloud. Comentarios «vocerocrm-cloud NNN» son trazas internas; no tocar. Alcance recomendado: **solo** README (27 menciones), `.env.example` y `docs/clientes` si existe; ningún `.py`.
- **Prueba.** `grep -rn "x-vocero\|/vocero/dispatch\|VOCERO_MODE" app tests` debe seguir igual antes y después; pytest completo.

### P2-9 Higiene detectada por mí

- Docstring de `crm.py:6` (lista 409 `ai_paused|window_closed`) y `test_despacho_superado.py:93-94` desactualizados tras P0-1.
- `scripts/e2e_contra_raiz.py:23` apunta a `--crm-dir ../vocero-crm`; el CRM actual es `../ferrychat`. Comprobar flags en la corrida (no verificado).

### Fuera de alcance AHORA (con argumento)

| Oportunidad | Por qué no | Depende del dueño |
|---|---|---|
| `documents`/`sources` en raíz | FerryChat raíz no tiene `/api/bot/documentos` ni `/fuentes` (`dossier:55`); `resources: []` (`F:bot/profile.ts:39`). Requiere endpoints y UI en el CRM. | Sí: ¿se quiere RAG/PDF en el CRM de código abierto? |
| `cancel_booking`/`list_bookings` | Raíz no los expone (`F:bookings/route.ts:80-81`); Nea los gatea con `supports_agenda_v2` (`tools.py:745-747`). | Sí |
| `ensayo` en raíz | 404 fuera de multi-org (`ensayo.py:303-305`, `test_ensayo.py`); el Laboratorio 033/069 usa despacho real (`F:lab/simular.ts:64-70`). | No urgente |
| Integración 080 con el bot | Cero referencias en `bot/brains/dispatch/lab` (`dossier:138`); el catálogo es del cerebro. Un consumo por `/api/bot/*` sería contrato público nuevo (versionar, `AGENTS.md`). | **Sí, decisión de producto** |
| Quitar `x-vocero-*`/`VOCERO_MODE` | Contrato público en ambos repos. | No |

## 3. Orden de ejecución y criterios de aceptación

Sync ya hecho aparte. Cada hito es un PR contra `main` de Nea, pytest completo en verde.

| # | PR | Archivos | Se puede en paralelo con | Criterio medible |
|---|---|---|---|---|
| 1 | `fix(crm): una respuesta por ráfaga en raíz (075)` P0-1 | `app/crm.py`, `app/crm_brains.py` (import), `tests/test_despacho_superado.py`, `tests/test_despacho_raiz.py`, `tests/test_sender.py` | 2, 3 (archivos distintos salvo `crm.py`, ver nota) | pytest completo sin nuevos rojos; cuerpo sin despacho idéntico al de hoy; cuerpo con despacho = gemelo byte/orden; 409 → silencio sin `post_handoff` ni `add_message` |
| 2 | `fix(crm): handoff sin_respuesta en raíz` P1-2 | `app/crm.py:166`, `tests/test_handoff_reason.py` | tras 1 (mismo archivo; mejor mismo PR si se prefiere) | `canonical_handoff_reason("sin_respuesta")=="sin_respuesta"`; `sin_credencial` sigue → `modelo` |
| 3 | `feat(health): diagnóstico de firma` P1-3 | `app/main.py`, `app/dispatch.py`, `app/state.py`, tests | 1 y 2 | `/health` muestra `firmaInvalidaUltimoEn`; log de arranque con secreto corto |
| 4 | `test/chore: entorno` P2-6, P2-7 | `tests/test_velocidad.py`, `app/pdf_extract.py` | cualquiera | pytest en macOS: 0 failed (hoy 2); en CI/Linux sin cambios |
| 5 | `docs: rebrand mínimo + demo` P2-5, P2-8, P2-9 | README, `.env.example`, `docs/` | cualquiera | grep de contrato (P2-8) idéntico; ningún `.py` de `app/` modificado |

Nota: 1 y 2 tocan `crm.py`; para evitar conflictos, mejor 1→2 en serie o un solo PR. 3, 4 y 5 son independientes.

**Gate de aceptación global antes de demo:** E2E §4 con el par real (escenarios de ráfaga, mensaje mientras piensa y persona atiende) y secretos verificados.

## 4. Pruebas

### Nea (`cd N && .venv/bin/python -m pytest …`)

- Completa: `.venv/bin/python -m pytest -q` (línea base hoy: 2 failed / 697 passed / 30 skipped). Una sola prueba: `.venv/bin/python -m pytest -q tests/test_despacho_superado.py::test_superado_calla_sin_handoff_y_el_siguiente_contesta_una_vez`.
- Contrato, despacho y envío: `tests/test_despacho_raiz.py`, `tests/test_despacho_superado.py`, `tests/test_sender.py`, `tests/test_dispatch_durable.py`, `tests/test_olvido.py`.
- Handoff y red de seguridad: `tests/test_handoff_reason.py`, `tests/test_red_de_seguridad.py`.
- Candados, atención humana, agenda y etapas: `tests/test_candados.py`, `tests/test_atencion_humana.py`, `tests/test_citas_en_contexto.py`, `tests/test_mover_etapa.py`, `tests/test_agenda_208.py`.
- Modo cloud (regresión de P0-1 por el import y `crm_brains`): `tests/test_cloud_mode.py`, `tests/test_documentos.py`, `tests/test_fuentes.py`.
- PgStore/cola durable: `TEST_DATABASE_URL=postgresql://… .venv/bin/python -m pytest -q tests/test_pg_store.py` (30 skipped hoy; requiere Postgres, README:436). Usar Docker oficial (`postgres:16`) antes de instalar nada local.

### FerryChat (en `F`; sin cambios planificados)

- `pnpm typecheck && pnpm lint && pnpm test`. `pnpm build` solo si se modifica FerryChat o antes de publicar imagen (no hace falta para el plan).
- Contrato (verde hoy, 57 tests): `pnpm vitest run tests/unit/despacho-contrato.test.ts tests/unit/una-respuesta-contrato.test.ts tests/unit/atencion-humana-contrato.test.ts tests/unit/openapi.test.ts`. Gemelos de Nea: `test_despacho_raiz.py`, `test_despacho_superado.py`, `test_atencion_humana.py`.

### E2E (qué cubre cada uno)

| Script | Cerebro | Cubre | Limitación |
|---|---|---|---|
| `F:scripts/e2e-despacho.mjs` | falso (`scripts/lib/cerebro-falso.mjs`) | firma, despacho, reintentos, caída a humano | no ejerce a Nea |
| `e2e-rafaga` (078), `e2e-una-respuesta` (075), `e2e-la-ia-vuelve` (076), `e2e-esperando` (077) | falso | ventana adaptativa, 409 `dispatch_superado`, reactivación, «Esperando» | el 409 se prueba contra un cerebro que ya lo pide; **no** demuestra que Nea lo pida (eso es P0-1) |
| `F:scripts/e2e-api-mcp.mjs` | falso | API v1, MCP, simulación | sin Nea |
| `N:scripts/e2e_contra_raiz.py` | **Nea real** | par completo con wa-mock, Postgres y llave de modelo | no se ejecutó (requiere Postgres, `.env`, llave); `:23` usa `../vocero-crm`; el docstring sugiere `--crm-dir`, apuntar a `../ferrychat`. Añadir escenario «mensaje mientras piensa» y comprobar 1 solo saliente |

Orden recomendado: pytest Nea → vitest contrato FerryChat → `e2e_contra_raiz.py` → `e2e-una-respuesta`/`e2e-despacho` de FerryChat con la URL de Nea real en vez del cerebro falso (si el arnés lo admite; no comprobado).

### Checklist manual mínimo de demo (Ferretería El Martillo y Comarca Travel; `pnpm seed:ferreteria` / `seed:agencia`)

Requisitos: mismo secreto en ambos `.env`, `BRAIN_DISPATCH_URL=http://<host-nea>:8000/vocero/dispatch`, `BRAIN_HEALTH_URL=…/health`, `AGENT_COALESCE_MS=3000-4000`, agente encendido, `WA_MOCK_ENABLED=true`.
1. **Ráfaga de dos mensajes** («hola», «¿tienen taladros?») dentro de la ventana → una sola respuesta.
2. **Mensaje mientras piensa**: segundo mensaje tras 5-8 s del primero → en logs de Nea `superado… callo`, el CRM registra `409 dispatch_superado`, **una** respuesta y sin traspaso.
3. **Persona atiende y IA vuelve**: pausa, la persona escribe, reactivar → Nea contesta sin contradecirla (nota `UNA PERSONA DEL EQUIPO…`, `atencion_humana.py:90-110`).
4. **Traspaso**: «quiero hablar con un asesor» → `handoff.reason=cliente`, tarjeta «Esperando».
5. **Cita** (Comarca Travel, con `AGENDA=on`): ofrece huecos del CRM y reserva solo uno ofrecido (`availability`→`bookings`).
6. **Pedido/catálogo por KB** (Ferretería): Nea responde desde la KB/perfil; **sin** tocar 080 (`PEDIDOS` puede estar apagado).
7. **Secreto roto a propósito**: debe verse el diagnóstico de P1-3.

### Qué NO se puede probar aún

- Que 080 dialogue con el bot: no existe superficie (`dossier:138`).
- Documentos, fuentes, agenda v2, ensayo contra raíz: no existen en raíz.
- La cola durable en Postgres real (30 skipped) y `e2e_contra_raiz.py` completo: no ejecutados en este análisis (requieren servicios y una llave).
- Eventos `relaunch`/red de seguridad de 10 min extremo a extremo: se pueden provocar solo con `RED_DE_SEGURIDAD_MS`/tiempo simulado de FerryChat (`e2e-una-respuesta` los simula); contra Nea real no hay arnés.

## 5. Decisiones abiertas para el dueño

1. **¿Fusionar P0-1 y P1-2 en un solo PR?** Recomiendo sí (mismo archivo, mismo tema de contrato, una sola corrida del E2E).
2. **¿Mantener la degradación a «sin `dispatchId`» ante 404/422?** Recomiendo sí: prefiere una respuesta posiblemente duplicada a un cliente sin respuesta durante 24 h.
3. **¿Rebrand de documentación (README «Vocero» → «FerryChat»)?** Recomiendo solo documentación; el contrato `x-vocero-*`, `/vocero/dispatch`, `VOCERO_MODE` no se renombra sin una versión mayor en ambos repos.
4. **¿Arreglar `pdf_extract.py` para macOS?** Recomiendo sí (guard por `linux`): sin ello PDFs entrantes fallan silenciosamente en dev Mac. Si se prefiere no tocar código de seguridad, aislar el test con `skipif(sys.platform=="darwin")`.
5. **¿Cuándo se publica?** Los cambios van a «Sin publicar» (`CHANGELOG.md:7`). Recomiendo tag `2.0.3` tras el E2E y que `.github/workflows/tests.yml` (rama `sync/upstream`) se commitee aparte como `chore(ci)`.
6. **¿Catálogo/pedidos (080) en el contrato del bot?** Recomiendo **no por ahora**: la demo se sostiene con KB; si se quiere, abrir spec en FerryChat primero (contrato público aditivo) y luego una herramienta de lectura en Nea.
