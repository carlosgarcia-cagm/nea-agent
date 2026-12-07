#!/usr/bin/env node
/**
 * Sincroniza este fork de Nea con su upstream (kevinrivm/nea-agent).
 *
 * Modelo (docs/sync-upstream.md):
 *
 *   main          el producto, donde se trabaja: aquí viven los cambios propios.
 *   sync/upstream la rama de sincronización: recibe `upstream/main` y desde ahí
 *                 se mergea a `main`.
 *
 * El merge del upstream ocurre en un worktree aparte para no ocupar `main`:
 * se puede seguir trabajando en una pestaña mientras la sincronización corre
 * en otra. No hay rebrand: el fork se llama igual que el upstream.
 *
 * Uso:
 *
 *   node scripts/sync-upstream.mjs              # fetch + merge en el worktree
 *   node scripts/sync-upstream.mjs --to-main    # además mergea en main
 *   node scripts/sync-upstream.mjs --dry-run    # solo imprime el plan
 *   node scripts/sync-upstream.mjs --no-fetch   # usa el upstream/main local
 *
 * Nunca hace push ni force. Publicar `sync/upstream` y mover `main` es una
 * decisión de quien revisa el resultado.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

const RAMA = "sync/upstream";
const REMOTO = "upstream";
const RAMA_REMOTA = `${REMOTO}/main`;
const RAMA_PRODUCTO = "main";
const REMOTO_URL = "https://github.com/kevinrivm/nea-agent.git";

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const NO_FETCH = args.includes("--no-fetch");
const TO_MAIN = args.includes("--to-main");
const AYUDA = args.includes("--help") || args.includes("-h");

// --- Salida ----------------------------------------------------------------

const COLOR = process.stdout.isTTY && !process.env.NO_COLOR;
const pintar = (codigo) => (texto) => (COLOR ? `\u001b[${codigo}m${texto}\u001b[0m` : texto);
const azul = pintar("36");
const ambar = pintar("33");
const rojo = pintar("31");
const verde = pintar("32");
const tenue = pintar("2");

function paso(texto) {
  console.log(`\n${azul("▸")} ${texto}`);
}

function aviso(texto) {
  console.log(`${ambar("!")} ${texto}`);
}

function morir(texto) {
  console.error(`\n${rojo("✗")} ${texto}`);
  process.exit(1);
}

if (AYUDA) {
  console.log(
    [
      "Sincroniza el fork de Nea con upstream/main en un worktree aparte.",
      "",
      "  node scripts/sync-upstream.mjs              fetch + merge en el worktree de sync/upstream",
      "  node scripts/sync-upstream.mjs --to-main    además mergea sync/upstream en main",
      "  node scripts/sync-upstream.mjs --dry-run    imprime el plan sin tocar nada",
      "  node scripts/sync-upstream.mjs --no-fetch   usa el upstream/main que ya hay en local",
      "",
      "Nunca hace push ni force.",
    ].join("\n"),
  );
  process.exit(0);
}

// --- git -------------------------------------------------------------------

const ENTORNO = {
  ...process.env,
  // `--no-edit` ya cubre el mensaje del merge; esto es el cinturón: un merge
  // nunca debe quedarse esperando a un editor que nadie abrió.
  GIT_MERGE_AUTOEDIT: "no",
  GIT_EDITOR: "true",
  // Si el remoto pide credenciales, falla en vez de colgarse.
  GIT_TERMINAL_PROMPT: "0",
};

function git(argv, { cwd = null, heredar = false } = {}) {
  const finales = cwd ? ["-C", cwd, ...argv] : argv;
  const r = spawnSync("git", finales, {
    stdio: heredar ? "inherit" : "pipe",
    encoding: "utf8",
    env: ENTORNO,
  });
  if (r.error) morir(`No se pudo ejecutar git: ${r.error.message}`);
  return r;
}

function gitTexto(argv, opciones) {
  const r = git(argv, opciones);
  if (r.status !== 0) {
    morir(`\`git ${argv.join(" ")}\` falló:\n${(r.stderr || "").trim()}`);
  }
  return (r.stdout || "").trim();
}

function gitOk(argv, opciones) {
  return git(argv, opciones).status === 0;
}

function listarWorktrees() {
  const lineas = gitTexto(["worktree", "list", "--porcelain"]).split("\n");
  const lista = [];
  let actual = null;
  for (const linea of lineas) {
    if (linea.startsWith("worktree ")) {
      if (actual) lista.push(actual);
      actual = {
        ruta: linea.slice("worktree ".length),
        rama: null,
        desprendido: false,
        bloqueada: false,
      };
    } else if (!actual) {
      continue;
    } else if (linea.startsWith("branch ")) {
      actual.rama = linea.slice("branch ".length).replace(/^refs\/heads\//, "");
    } else if (linea === "detached") {
      actual.desprendido = true;
    } else if (linea.startsWith("locked")) {
      actual.bloqueada = true;
    }
  }
  if (actual) lista.push(actual);
  return lista;
}

/** Cambios rastreados sin confirmar: lo sin seguimiento no estorba. */
function cambiosRastreados(ruta) {
  return gitTexto(["status", "--porcelain", "--untracked-files=no"], { cwd: ruta });
}

function mergeEnCurso(ruta) {
  return (
    gitOk(["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], { cwd: ruta }) ||
    gitOk(["rev-parse", "--verify", "--quiet", "REBASE_HEAD"], { cwd: ruta })
  );
}

function conflictos(ruta) {
  return gitTexto(["diff", "--name-only", "--diff-filter=U"], { cwd: ruta });
}

/** Explica un merge detenido con rutas relativas al worktree, sin resolver nada. */
function explicarConflictos(ruta, donde) {
  const relativas = conflictos(ruta)
    .split("\n")
    .filter(Boolean)
    .map((archivo) => `  ${archivo}`)
    .join("\n");

  console.error(`\n${rojo("✗ Hay conflictos en " + donde + ": el merge queda en curso, sin tocar.")}`);
  if (relativas) console.error(`\nArchivos en conflicto:\n${relativas}`);
  console.error(
    [
      "",
      `No se abrió ningún editor ni se resolvió nada a ciegas. Para cerrarlo, en ${ruta}:`,
      "  1. Resuelve cada archivo a mano.",
      "  2. git add <archivo>   (o git add -A cuando esté todo)",
      "  3. git commit          (el mensaje del merge ya está preparado)",
      "",
      "Para abandonar el merge: git merge --abort",
      `Los pasos de arriba se corren dentro del worktree: cd ${ruta}`,
    ].join("\n"),
  );
  process.exit(1);
}

// --- Contexto --------------------------------------------------------------

// Todo se hace desde la raíz del repo, venga de donde venga la invocación.
const raizGit = git(["rev-parse", "--show-toplevel"]);
if (raizGit.status !== 0 || !raizGit.stdout.trim()) {
  morir("Esto no parece un repositorio git (o git no está disponible).");
}
const raiz = raizGit.stdout.trim();
process.chdir(raiz);

const rutaPorDefecto = resolve(join(raiz, "..", "worktrees", basename(raiz), "sync-upstream"));
const existeRama = gitOk(["show-ref", "--verify", "--quiet", `refs/heads/${RAMA}`]);
const worktrees = listarWorktrees();
const worktreeDeRama = worktrees.find((w) => w.rama === RAMA) || null;
const rutaWorktree = worktreeDeRama ? worktreeDeRama.ruta : rutaPorDefecto;
const rutaOcupada = existsSync(rutaWorktree) && !worktreeDeRama;
const remotoConfigurado = gitOk(["remote", "get-url", REMOTO]);

// --- Modo ensayo -----------------------------------------------------------

if (DRY) {
  const plan = [
    NO_FETCH ? `git fetch ${REMOTO}            (se omite: --no-fetch)` : `git fetch ${REMOTO}`,
    existeRama
      ? `reutilizar la rama local ${RAMA}`
      : `git branch --no-track ${RAMA} ${RAMA_REMOTA}`,
    worktreeDeRama
      ? `reutilizar el worktree ${rutaWorktree}`
      : rutaOcupada
        ? `✗ ${rutaWorktree} ya existe y no es un worktree registrado: abortaría`
        : `git worktree add ${rutaWorktree} ${RAMA}`,
    `dentro del worktree: exigir el árbol limpio (lo sin seguimiento da igual)`,
    `git merge --no-edit ${RAMA_REMOTA}   (si hay conflicto: se detiene y explica)`,
    TO_MAIN
      ? `git merge --no-edit ${RAMA} en el worktree de ${RAMA_PRODUCTO}`
      : tenue(`main no se toca; al final se imprime el comando para mergear a mano`),
  ];

  console.log(`${azul("Plan de sync/upstream")} ${tenue("(ensayo: no se ejecuta nada)")}\n`);
  plan.forEach((p, i) => console.log(`  ${String(i + 1).padStart(2)}. ${p}`));

  const ramaActual = gitTexto(["branch", "--show-current"]) || "(HEAD desprendido)";
  const sucioRama = cambiosRastreados(raiz);
  console.log(
    `\n${tenue(`Raíz: ${raiz}\nRama actual: ${ramaActual} · worktree de la rama actual: ${sucioRama ? "con cambios sin confirmar" : "limpio"}`)}`,
  );
  if (!remotoConfigurado) {
    aviso(`No hay remoto ${REMOTO}; un sync real abortaría con el arreglo exacto.`);
  } else if (!NO_FETCH && !gitOk(["rev-parse", "--verify", "--quiet", RAMA_REMOTA])) {
    aviso(`No existe ${RAMA_REMOTA} en local todavía; un sync real lo traería con git fetch.`);
  }
  if (rutaOcupada) {
    aviso(`${rutaWorktree} existe y no está registrado como worktree: hay que despejarlo.`);
  }
  console.log(
    `\n${tenue("Al terminar no publica nada: solo deja el resultado en la rama local.")}`,
  );
  process.exit(0);
}

// --- Remoto y fetch --------------------------------------------------------

if (!remotoConfigurado) {
  morir(
    [
      `No existe el remoto \`${REMOTO}\`.`,
      "Configúralo y vuelve a intentarlo:",
      `  git remote add ${REMOTO} ${REMOTO_URL}`,
      `  git fetch ${REMOTO}`,
    ].join("\n"),
  );
}

if (NO_FETCH) {
  aviso(`--no-fetch: se usa ${RAMA_REMOTA} tal como está en local.`);
} else {
  paso(`git fetch ${REMOTO}`);
  const r = git(["fetch", REMOTO], { heredar: true });
  if (r.status !== 0) {
    morir(`No se pudo actualizar \`${REMOTO}\`. Revisa la conexión y que el remoto exista.`);
  }
}

if (!gitOk(["rev-parse", "--verify", "--quiet", RAMA_REMOTA])) {
  morir(
    [
      `No existe ${RAMA_REMOTA}.`,
      "Si el fetch se saltó con --no-fetch, corre el sync sin esa bandera;",
      "si el remoto aún no está, regístralo:",
      `  git remote add ${REMOTO} ${REMOTO_URL}`,
      `  git fetch ${REMOTO}`,
    ].join("\n"),
  );
}

// --- Rama de sincronización ------------------------------------------------

if (existeRama) {
  aviso(`La rama ${RAMA} ya existe en local: se reutiliza.`);
} else {
  paso(`Crear ${RAMA} desde ${RAMA_REMOTA}`);
  // --no-track: la rama es local; sin seguimiento, un `git push` sin destino
  // no puede apuntar al repo del upstream por accidente.
  const r = git(["branch", "--no-track", RAMA, RAMA_REMOTA], { heredar: true });
  if (r.status !== 0) morir(`No se pudo crear ${RAMA}.`);
}

// --- Worktree --------------------------------------------------------------

if (worktreeDeRama) {
  aviso(`Worktree de ${RAMA}: ${rutaWorktree}`);
} else if (rutaOcupada) {
  morir(
    [
      `${rutaWorktree} ya existe y no está registrado como worktree de git.`,
      "No se toca: podría tener archivos tuyos. Elige uno de estos caminos:",
      `  # moverlo a otro sitio y volver a intentarlo:`,
      `  mv ${rutaWorktree} ${rutaWorktree}.bak`,
      `  node scripts/sync-upstream.mjs --no-fetch`,
      `  # o registrar el worktree que ya está en esa ruta:`,
      `  git worktree add ${rutaWorktree} ${RAMA}`,
    ].join("\n"),
  );
} else {
  paso(`Crear el worktree ${rutaWorktree}`);
  if (!existsSync(dirname(rutaWorktree))) {
    mkdirSync(dirname(rutaWorktree), { recursive: true });
  }
  const r = git(["worktree", "add", rutaWorktree, RAMA], { heredar: true });
  if (r.status !== 0) morir(`No se pudo crear el worktree en ${rutaWorktree}.`);
}

// --- Árbol limpio dentro del worktree --------------------------------------

if (mergeEnCurso(rutaWorktree)) {
  morir(
    [
      `El worktree ${rutaWorktree} tiene un merge o un rebase a medias.`,
      "Termínalo o abandónalo antes de volver a sincronizar:",
      `  cd ${rutaWorktree} && git merge --abort`,
    ].join("\n"),
  );
}

const sucioWorktree = cambiosRastreados(rutaWorktree);
if (sucioWorktree) {
  const lineas = sucioWorktree.split("\n");
  const muestra = lineas.slice(0, 12).join("\n");
  const mas = lineas.length > 12 ? "\n…" : "";
  morir(
    [
      `El worktree ${rutaWorktree} tiene cambios rastreados sin confirmar;`,
      "un sync así mezclaría tus cambios con los del upstream.",
      "",
      muestra + mas,
      "",
      "Confírmalos o guárdalos y vuelve a intentarlo:",
      `  cd ${rutaWorktree}`,
      '  git add -A && git commit -m "…"',
      '  # o bien: git stash push -u -m "antes de sync:upstream"',
    ].join("\n"),
  );
}

if (!gitOk(["rev-parse", "--verify", "--quiet", "HEAD"], { cwd: rutaWorktree })) {
  morir(`El worktree ${rutaWorktree} no tiene HEAD: revisa que la rama ${RAMA} exista.`);
}

// --- Merge -----------------------------------------------------------------

const antes = gitTexto(["rev-parse", "HEAD"], { cwd: rutaWorktree });
paso(`git merge --no-edit ${RAMA_REMOTA}  ${tenue(`(en ${rutaWorktree})`)}`);
const merge = git(["merge", "--no-edit", RAMA_REMOTA], { cwd: rutaWorktree, heredar: true });

if (merge.status !== 0) {
  if (conflictos(rutaWorktree)) {
    explicarConflictos(rutaWorktree, RAMA);
  }
  morir("El merge falló sin conflictos de contenido. Revisa la salida de arriba.");
}

const despues = gitTexto(["rev-parse", "HEAD"], { cwd: rutaWorktree });
const asunto = gitTexto(["log", "-1", "--pretty=%s"], { cwd: rutaWorktree });
const corto = gitTexto(["rev-parse", "--short", "HEAD"], { cwd: rutaWorktree });
const porDelante = gitTexto(["rev-list", "--count", `${RAMA_REMOTA}..${RAMA}`], {
  cwd: rutaWorktree,
});

if (antes === despues) {
  console.log(`\n${verde("✓")} ${RAMA} ya estaba al día: ${corto} ${tenue(asunto)}`);
} else {
  console.log(`\n${verde("✓")} ${RAMA} avanzó a ${corto} ${tenue(asunto)}`);
}
if (Number(porDelante) > 0) {
  aviso(
    `${RAMA} lleva ${porDelante} commit(s) propios sobre ${RAMA_REMOTA} (conflictos ya resueltos o ajustes del fork).`,
  );
}

// --- main (opcional) -------------------------------------------------------

if (TO_MAIN) {
  const wtMain = listarWorktrees().find((w) => w.rama === RAMA_PRODUCTO) || null;
  if (!wtMain) {
    morir(
      [
        `${RAMA_PRODUCTO} no está en ningún worktree: no se puede mergear sin moverte tú.`,
        `  ${RAMA} quedó actualizada. Cuando quieras, a mano:`,
        `  git switch ${RAMA_PRODUCTO} && git merge --no-edit ${RAMA}`,
      ].join("\n"),
    );
  }

  if (mergeEnCurso(wtMain.ruta)) {
    morir(
      [
        `El worktree de ${RAMA_PRODUCTO} (${wtMain.ruta}) tiene un merge o rebase a medias.`,
        "Termínalo o abandónalo antes de mergear:",
        `  cd ${wtMain.ruta} && git merge --abort`,
      ].join("\n"),
    );
  }

  const sucioMain = cambiosRastreados(wtMain.ruta);
  if (sucioMain) {
    const lineas = sucioMain.split("\n");
    morir(
      [
        `El worktree de ${RAMA_PRODUCTO} (${wtMain.ruta}) tiene cambios sin confirmar;`,
        "no se mergea encima de trabajo a medias.",
        "",
        lineas.slice(0, 12).join("\n") + (lineas.length > 12 ? "\n…" : ""),
        "",
        "Confírmalos o guárdalos y repite:",
        `  cd ${wtMain.ruta}`,
        '  git add -A && git commit -m "…"',
      ].join("\n"),
    );
  }

  paso(`git merge --no-edit ${RAMA}  ${tenue(`(en ${wtMain.ruta})`)}`);
  const mergeMain = git(["merge", "--no-edit", RAMA], { cwd: wtMain.ruta, heredar: true });

  if (mergeMain.status !== 0) {
    if (conflictos(wtMain.ruta)) {
      explicarConflictos(wtMain.ruta, RAMA_PRODUCTO);
    }
    morir(`El merge en ${RAMA_PRODUCTO} falló sin conflictos de contenido.`);
  }

  const cortoMain = gitTexto(["rev-parse", "--short", "HEAD"], { cwd: wtMain.ruta });
  console.log(`\n${verde("✓")} ${RAMA_PRODUCTO} avanzó a ${cortoMain}`);
} else {
  console.log(
    [
      "",
      tenue("Siguiente paso (a mano, cuando revises el resultado):"),
      `  git switch ${RAMA_PRODUCTO} && git merge --no-edit ${RAMA}`,
    ].join("\n"),
  );
}

console.log(
  [
    "",
    tenue(`Nada se ha publicado: ${RAMA} sigue solo en local y no se hizo push ni force.`),
    tenue(`Para repetir sin red: node scripts/sync-upstream.mjs --no-fetch`),
  ].join("\n"),
);
