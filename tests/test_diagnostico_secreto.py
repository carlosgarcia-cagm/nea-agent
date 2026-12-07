"""P1-3 — diagnóstico del secreto de despacho y de las firmas inválidas.

El fallo que esto persigue es el más silencioso del par: el CRM firma con
`BOT_API_KEY`, Nea verifica con `CRM_BOT_API_KEY`, y si no son la misma todo
despacho sale 401 sin que nadie se entere (el CRM no reintenta un 4xx y en la
bandeja solo se ve «error»).

Dos cosas no se negocian:

- El secreto **nunca** se imprime: al arrancar se dice de dónde sale y una
  huella sha256 corta con la que comparar los dos lados.
- `/health` sigue decidiendo su código HTTP por la base. El bloque `despacho`
  es aditivo y solo aparece cuando hubo una firma inválida.
"""
from __future__ import annotations

import hashlib
import json
import logging
from datetime import datetime, timedelta

import httpx

from app.main import _avisar_secreto_de_despacho, create_app, huella_de_secreto
from app.state import utcnow
from tests.conftest import evento_despacho, firmar, make_ctx, make_settings

SECRETO = "secreto-de-despacho-de-prueba-0123456789"


def _cliente(ctx):
    app = create_app(ctx=ctx)
    return httpx.AsyncClient(
        transport=httpx.ASGITransport(app=app), base_url="http://bot.test"
    )


# ── La huella ─────────────────────────────────────────────────────────────


def test_la_huella_es_el_sha256_corto_y_no_el_secreto():
    huella = huella_de_secreto(SECRETO)
    assert huella == hashlib.sha256(SECRETO.encode()).hexdigest()[:6]
    assert len(huella) == 6
    assert huella not in SECRETO
    assert huella_de_secreto("") == ""


# ── El aviso del arranque ─────────────────────────────────────────────────


def test_el_arranque_dice_de_donde_sale_el_secreto_y_su_huella(caplog):
    settings = make_settings(crm_bot_api_key=SECRETO)
    with caplog.at_level(logging.INFO, logger="nea.main"):
        _avisar_secreto_de_despacho(settings)
    texto = caplog.text
    assert "CRM_BOT_API_KEY" in texto
    assert huella_de_secreto(SECRETO) in texto
    # Ni el secreto ni un trozo largo suyo.
    assert SECRETO not in texto
    assert SECRETO[:16] not in texto


def test_en_cloud_dice_que_el_secreto_es_el_de_la_plataforma(caplog):
    settings = make_settings(
        vocero_mode="cloud", crm_organization="mi-negocio", crm_brain_secret=SECRETO
    )
    with caplog.at_level(logging.INFO, logger="nea.main"):
        _avisar_secreto_de_despacho(settings)
    texto = caplog.text
    assert "CRM_BRAIN_SECRET" in texto
    assert huella_de_secreto(SECRETO) in texto
    assert SECRETO not in texto


def test_sin_secreto_avisa_de_que_todo_sera_401(caplog):
    settings = make_settings(crm_bot_api_key="")
    with caplog.at_level(logging.INFO, logger="nea.main"):
        _avisar_secreto_de_despacho(settings)
    errores = [r for r in caplog.records if r.levelno == logging.ERROR]
    assert len(errores) == 1
    assert "CRM_BOT_API_KEY" in errores[0].getMessage()
    assert "401" in errores[0].getMessage()


def test_un_secreto_corto_avisa_que_el_crm_puede_rechazarlo(caplog):
    settings = make_settings(crm_bot_api_key="corto")
    with caplog.at_level(logging.INFO, logger="nea.main"):
        _avisar_secreto_de_despacho(settings)
    avisos = [
        r for r in caplog.records
        if r.levelno == logging.WARNING
    ]
    assert any("al menos 16" in r.getMessage() for r in avisos)
    assert "corto" not in caplog.text


def test_un_secreto_largo_no_se_queja(caplog):
    with caplog.at_level(logging.INFO, logger="nea.main"):
        _avisar_secreto_de_despacho(make_settings(crm_bot_api_key=SECRETO))
    assert not [r for r in caplog.records if r.levelno >= logging.WARNING]


# ── La firma inválida y /health ───────────────────────────────────────────


async def test_health_sin_firmas_invalidas_no_lleva_el_bloque():
    ctx = make_ctx()
    async with _cliente(ctx) as client:
        resp = await client.get("/health")
    assert resp.status_code == 200
    assert "despacho" not in resp.json()
    await ctx.crm.aclose()


async def test_una_firma_invalida_queda_en_health_y_no_lo_tumba():
    ctx = make_ctx()
    assert ctx.firma_invalida_ultimo is None
    cuerpo = json.dumps(evento_despacho()).encode()
    async with _cliente(ctx) as client:
        despacho = await client.post(
            "/vocero/dispatch",
            content=cuerpo,
            headers={"x-vocero-signature": firmar(cuerpo, "otro-secreto")},
        )
        salud = await client.get("/health")
    assert despacho.status_code == 401
    assert salud.status_code == 200
    visto = datetime.fromisoformat(salud.json()["despacho"]["firmaInvalidaUltimoEn"])
    assert utcnow() - visto < timedelta(minutes=1)
    assert ctx.firma_invalida_ultimo is not None
    await ctx.crm.aclose()


async def test_una_firma_valida_no_ensucia_el_diagnostico():
    ctx = make_ctx()
    cuerpo = json.dumps(evento_despacho()).encode()
    async with _cliente(ctx) as client:
        despacho = await client.post(
            "/vocero/dispatch",
            content=cuerpo,
            headers={"x-vocero-signature": firmar(cuerpo, ctx.settings.dispatch_secret)},
        )
        salud = await client.get("/health")
    assert despacho.status_code == 200
    assert ctx.firma_invalida_ultimo is None
    assert "despacho" not in salud.json()
    await ctx.crm.aclose()


async def test_sin_cabecera_tambien_cuenta_y_el_log_dice_que_mirar(caplog):
    ctx = make_ctx()
    cuerpo = json.dumps(evento_despacho()).encode()
    with caplog.at_level(logging.WARNING, logger="nea.dispatch"):
        async with _cliente(ctx) as client:
            resp = await client.post("/vocero/dispatch", content=cuerpo)
    assert resp.status_code == 401
    assert ctx.firma_invalida_ultimo is not None
    avisos = [r for r in caplog.records if r.levelno == logging.WARNING]
    assert len(avisos) == 1
    mensaje = avisos[0].getMessage()
    assert "x-vocero-signature" in mensaje
    assert "BOT_API_KEY" in mensaje and "CRM_BOT_API_KEY" in mensaje
    # El valor recibido (o el secreto de Nea) jamás sale en el log.
    assert ctx.settings.dispatch_secret not in mensaje
    await ctx.crm.aclose()


async def test_el_log_de_firma_distinta_no_copia_ningun_secreto(caplog):
    ctx = make_ctx()
    ajeno = "secreto-del-crm-que-no-coincide"
    cuerpo = json.dumps(evento_despacho()).encode()
    with caplog.at_level(logging.WARNING, logger="nea.dispatch"):
        async with _cliente(ctx) as client:
            resp = await client.post(
                "/vocero/dispatch",
                content=cuerpo,
                headers={"x-vocero-signature": firmar(cuerpo, ajeno)},
            )
    assert resp.status_code == 401
    mensaje = "\n".join(
        r.getMessage() for r in caplog.records if r.levelno == logging.WARNING
    )
    assert "no coincide" in mensaje
    assert ajeno not in mensaje
    assert ctx.settings.dispatch_secret not in mensaje
    await ctx.crm.aclose()


async def test_health_con_despacho_no_lleva_secretos_ni_urls():
    ctx = make_ctx()
    ctx.firma_invalida_ultimo = utcnow() - timedelta(seconds=5)
    async with _cliente(ctx) as client:
        resp = await client.get("/health")
    texto = resp.text
    assert ctx.settings.dispatch_secret not in texto
    assert ctx.settings.crm_base_url not in texto
    await ctx.crm.aclose()


async def test_health_sigue_siendo_503_si_la_base_no_contesta(monkeypatch):
    """/health decide el código por la base; el diagnóstico no lo cambia."""
    ctx = make_ctx()
    ctx.firma_invalida_ultimo = utcnow()

    async def caida():
        raise OSError("connection refused")

    monkeypatch.setattr(ctx.store, "ping", caida)
    async with _cliente(ctx) as client:
        resp = await client.get("/health")
    assert resp.status_code == 503
    assert resp.json()["status"] == "degraded"
    await ctx.crm.aclose()
