# Sincronizar el fork con upstream

Este repositorio es un fork de `kevinrivm/nea-agent`. El producto se trabaja en
`main`; `upstream/main` se integra a través de una rama de sincronización, y el
merge ocurre en un **worktree aparte** para no ocupar `main`: se puede seguir
trabajando en una pestaña mientras el sync corre en otra.

| Rama | Qué es |
|---|---|
| `main` | El producto donde se trabaja: aquí viven los cambios propios. |
| `sync/upstream` | Espejo de `upstream/main`. Solo local hasta que decidas publicarla. |
| `origin` | El fork (`carlosgarcia-cagm/nea-agent`). |
| `upstream` | El repo original (`kevinrivm/nea-agent`). |

No hay rebrand: el fork se llama igual que el upstream, así que
`sync/upstream` avanza con fast-forward casi siempre y `main` solo añade su
commit de merge. Nada se publica solo: el script nunca hace push ni force.

Requisitos: Node 18 o superior (solo para el script; no hay dependencias).

## Primera vez

```bash
git remote add upstream https://github.com/kevinrivm/nea-agent.git   # si falta
node scripts/sync-upstream.mjs        # crea sync/upstream y su worktree
```

El worktree queda en `../worktrees/nea-agent/sync-upstream` (hermano del repo).
Si `sync/upstream` ya existe pero sin worktree, el script lo crea ahí mismo.

## Día a día

```bash
node scripts/sync-upstream.mjs            # fetch + merge en el worktree
git switch main && git merge --no-edit sync/upstream
```

El script se lanza desde cualquier subdirectorio del repo y por defecto **no
toca `main`**: solo deja `sync/upstream` al día y te imprime el comando de
merge. Con `--to-main` además mergea en `main` (si su worktree está limpio).

| Bandera | Para qué |
|---|---|
| `--dry-run` | Imprime el plan y no toca nada. |
| `--no-fetch` | Usa el `upstream/main` que ya hay en local. |
| `--to-main` | Mergea `sync/upstream` en `main` al terminar. |
| `--help` | Recordatorio de lo anterior. |

Se niega a correr si el worktree tiene cambios **rastreados** sin confirmar (lo
sin seguimiento da igual) o un merge a medias. Todo se corre con
`GIT_EDITOR=true` y `GIT_TERMINAL_PROMPT=0`: nunca abre un editor ni se cuelga
pidiendo credenciales.

## Conflictos

El script no resuelve nada a ciegas. Si el merge choca, lo deja en curso y
lista los archivos en conflicto con rutas relativas al worktree:

```bash
cd ../worktrees/nea-agent/sync-upstream
# 1. resuelve cada archivo a mano
git add <archivo>        # o git add -A cuando esté todo
git commit               # el mensaje del merge ya está preparado
```

Para abandonar el merge: `git merge --abort`. Revisa el resultado antes de
seguir: los conflictos con el upstream son justo donde este fork se separa.

## Después

- No hace falta que `main` quede idéntico a `upstream/main`: basta con que
  tenga el merge de `sync/upstream` y que las pruebas estén en verde
  (`.venv/bin/python -m pytest -q`).
- Publicar `sync/upstream` y subir `main` son decisiones aparte:
  `git push origin sync/upstream` y `git push origin main`, siempre a mano.
- Si publicas `sync/upstream`, `.github/workflows/tests.yml` corre las pruebas
  también en sus pushes.
