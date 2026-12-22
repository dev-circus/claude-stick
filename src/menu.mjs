// © 2026 >devcircus_ · www.dev-circus.com · by Patrick B. Stang
// Entry point on the stick: unlocks the vault, shows the menu, starts Claude, saves on exit.

import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PLATFORMS, detectPlatform, paths } from './config.mjs';
import { newSession, sealDir, unsealToDir, verifyPassword, wipeDir } from './vault.mjs';
import { loadSettings, saveSettings, loadToken, saveToken, classifyToken, tokenEnv } from './state.mjs';
import { backupVault } from './backup.mjs';
import { TMP_PREFIX, clearBase, findLeftovers, fingerprint, markBase, vaultId } from './recover.mjs';
import { adoptHistory, fromStored, toStored } from './portable.mjs';
import { copyrightLine } from './copyright.mjs';
import { ensureBrowser, ensureClaude } from './setup.mjs';
import { browserCurrent } from './download.mjs';
import { runClaude, claudeEnv, prepareBrowser, mcpConfig } from './runner.mjs';
import { getClaudeRelease, installClaude, installedClaudeVersion } from './download.mjs';
import { ask, askHidden, bold, clear, confirm, cyan, dim, green, pause, red, say, selectMenu, status, yellow } from './ui.mjs';

const ROOT = path.resolve(process.env.STICK_ROOT ?? path.join(import.meta.dirname, '..'));
const KEY = detectPlatform();
const P = paths(ROOT, KEY);

let workDir = null; // temp folder on this computer, wiped at the end
let dataDir = null; // decrypted vault content (Claude's config folder)
let session = null;
let settings = null;
let token = null;
let busy = false;
let closing = null; // the one shutdown, shared by everyone who asks for it
let sealed = false; // the last save is done, the temp folder may be gone
let running = Promise.resolve(); // Claude, while it runs
let saving = Promise.resolve();
let lastMain = 0; // the highlight returns to where you were
let lastMore = 0;
const HELP = '↑ ↓ auswählen   Enter bestätigen   oder die Zahl tippen';

const isDir = (p) => {
  try {
    return fs.statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/** Encrypts the data folder into the vault. One save at a time. */
function save() {
  saving = saving.catch(() => {}).then(async () => {
    if (sealed) return;
    await sealDir(dataDir, P.vault, session);
    await markBase(workDir, P.vault);
  });
  return saving;
}

/** Offers to take over data that an earlier run could not save. */
async function recoverLeftovers(current) {
  const { id, created } = await vaultId(dataDir);
  const { own, foreign } = await findLeftovers(os.tmpdir(), id, current);
  if (created) await save();
  if (foreign) say(yellow('  Auf diesem Computer liegen ungespeicherte Daten eines anderen Tresors.'));
  for (const left of own) {
    say('');
    say(yellow(`  Ungespeicherte Daten vom ${left.when.toLocaleString('de-DE')} gefunden.`));
    if (!left.vaultUnchanged) say(yellow('  Achtung: Der Tresor wurde danach geändert. Übernehmen ersetzt ihn.'));
    if (await confirm('  Übernehmen?', left.vaultUnchanged)) {
      await wipeDir(dataDir);
      await fsp.cp(left.dataDir, dataDir, { recursive: true });
      await save();
      await clearBase(left.dir);
      await wipeDir(left.dir);
      say(green('  Übernommen und gespeichert.'));
    } else if (await confirm('  Diese Daten endgültig löschen?')) {
      await clearBase(left.dir);
      await wipeDir(left.dir);
    }
  }
  if (own.length || foreign) await pause();
}

function shutdown() {
  closing ??= finish();
  return closing;
}

async function finish() {
  if (session) {
    say(dim('\n  Speichere und verschlüssele ...'));
    try {
      await save();
    } catch (err) {
      say(red(`\n  Speichern fehlgeschlagen: ${err.message}`));
      say(red(`  Deine Daten bleiben unverschlüsselt hier liegen: ${workDir}`));
      say(red('  Starte den Stick wieder auf diesem Computer, dann kannst du sie übernehmen.'));
      return;
    }
    sealed = true;
  }
  if (workDir) {
    await clearBase(workDir);
    await wipeDir(workDir);
  }
  if (session && settings?.backupDir && isDir(path.dirname(settings.backupDir))) {
    try {
      await backupVault(P.vault, settings.backupDir);
      say(dim('  Backup angelegt.'));
    } catch (err) {
      say(yellow(`  Backup nicht möglich: ${err.message}`));
    }
  }
  say(green('  Fertig. Alles ist verschlüsselt gespeichert.'));
  say(green('  Du kannst den Stick jetzt sicher auswerfen.'));
}

function banner() {
  clear();
  say(bold(cyan('  CLAUDE-STICK')) + dim(`   ${PLATFORMS[KEY].label}`));
  say(dim('  ═══════════════════════════════════════════════════'));
}

// --- First start and unlock ----------------------------------------------------------

async function firstRun() {
  say('  Der Stick hat noch keinen Tresor. Wir legen jetzt einen an.');
  say('');
  say('  Im Tresor liegen dein Login, deine Einstellungen und der Verlauf.');
  say('  Er ist mit deinem Passwort verschlüsselt.');
  say('  ' + bold('Das Passwort lässt sich nicht zurücksetzen.'));
  say('  Lege es in deinen Passwortmanager, sonst ist alles für immer weg.');
  say('');
  for (;;) {
    const a = await askHidden('  Neues Passwort (mindestens 10 Zeichen): ');
    if (a.length < 10) {
      say(yellow('  Zu kurz. Ein Satz aus mehreren Wörtern ist gut zu merken und stark.'));
      continue;
    }
    const b = await askHidden('  Noch einmal: ');
    if (a !== b) {
      say(yellow('  Die beiden Eingaben passen nicht zusammen. Nochmal.'));
      continue;
    }
    say(dim('  Verschlüssele ...'));
    session = await newSession(a);
    await fsp.mkdir(dataDir, { recursive: true, mode: 0o700 });
    await save();
    return;
  }
}

async function unlock() {
  if (!fs.existsSync(P.vault)) return firstRun();
  let file = P.vault;
  for (let tries = 0; tries < 3; tries++) {
    const pw = await askHidden('  Passwort: ');
    try {
      session = await unsealToDir(file, pw, dataDir);
      return;
    } catch (err) {
      if (err.code === 'WRONG_PASSWORD') {
        say(yellow('  Falsches Passwort.'));
      } else if (err.code === 'CORRUPT' && file === P.vault && fs.existsSync(`${P.vault}.bak`)) {
        say(red('  Der Tresor ist beschädigt.'));
        if (await confirm('  Die vorherige Sicherung (vault.enc.bak) versuchen?', true)) {
          file = `${P.vault}.bak`;
          tries--;
        }
      } else {
        throw err;
      }
    }
  }
  throw new Error('Zu viele falsche Versuche.');
}

// --- Menu actions ---------------------------------------------------------------------

function projectDir() {
  return settings.projectDir && isDir(settings.projectDir) ? settings.projectDir : P.projects;
}

async function persist() {
  await saveSettings(dataDir, { ...settings, projectDir: toStored(ROOT, settings.projectDir) });
  await save();
}

async function chooseProject() {
  banner();
  await fsp.mkdir(P.projects, { recursive: true });
  const names = (await fsp.readdir(P.projects, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort();
  say(bold('  In welchem Ordner soll Claude arbeiten?'));
  say(dim('  Dateien in Projektordnern auf dem Stick sind nicht verschlüsselt.'));
  say(dim(`  ${HELP}`));
  say('');
  const items = [
    ...names.map((n, i) => ({ key: String(i + 1), label: n, hint: 'auf dem Stick' })),
    { key: 'n', label: 'Neuen Ordner auf dem Stick anlegen' },
    { key: 'e', label: 'Anderen Ordner auf diesem Computer eingeben' },
    { key: '0', label: 'Zurück', gapBefore: true },
  ];
  const current = names.findIndex((n) => path.join(P.projects, n) === settings.projectDir);
  const pick = await selectMenu(items, { initial: Math.max(current, 0) });
  if (pick === '0') return;
  if (pick === 'n') {
    const name = (await ask('  Name des neuen Ordners: ')).replace(/[\\/:*?"<>|]/g, '').trim();
    if (!name || name.startsWith('.')) return say(yellow('  Kein gültiger Name.'));
    await fsp.mkdir(path.join(P.projects, name), { recursive: true });
    settings.projectDir = path.join(P.projects, name);
  } else if (pick === 'e') {
    let p = await ask('  Ordner (Pfad einfügen): ');
    if (p.startsWith('~')) p = path.join(os.homedir(), p.slice(1));
    p = p.replace(/^["']|["']$/g, '');
    if (!p || !isDir(p)) {
      say(yellow('  Diesen Ordner gibt es nicht.'));
      return pause();
    }
    settings.projectDir = path.resolve(p);
  } else {
    settings.projectDir = path.join(P.projects, names[Number(pick) - 1]);
  }
  await persist();
}

async function toggleBrowser() {
  if (!settings.browser && !(await ensureBrowser(ROOT, KEY))) {
    say(yellow('  Der Browser bleibt aus.'));
    return pause();
  }
  settings.browser = !settings.browser;
  await persist();
}

async function login() {
  banner();
  say(bold('  Anmelden (einmalig)'));
  say('');
  say('  1. Gleich öffnet sich dein Webbrowser zum Anmelden.');
  say('  2. Danach zeigt Claude einen langen Schlüssel an (sk-ant-...).');
  say('  3. Kopiere ihn und füge ihn hier ein (er bleibt dabei unsichtbar).');
  say('');
  say(dim('  Der Schlüssel wird nur verschlüsselt auf dem Stick gespeichert.'));
  say(dim('  Verlierst du den Stick, widerrufst du ihn in deinen Kontoeinstellungen.'));
  say('');
  if (!fs.existsSync(P.claude)) {
    say(red('  Claude fehlt für dieses System auf dem Stick.'));
    return pause();
  }
  await ask(dim('  Weiter mit Enter ... '));
  const dir = projectDir();
  await fsp.mkdir(dir, { recursive: true });
  busy = true;
  try {
    running = runClaude({ bin: P.claude, args: ['setup-token'], cwd: dir, env: claudeEnv({ dataDir }), copyDir: path.join(workDir, 'bin') });
    await running;
  } catch (err) {
    say(red(`  Konnte Claude nicht starten: ${err.message}`));
  } finally {
    busy = false;
  }
  say('');
  const pasted = await askHidden('  Schlüssel einfügen (leer lassen = abbrechen): ', { paste: true });
  if (!pasted.trim()) return;
  const c = classifyToken(pasted);
  if (!c) {
    say(yellow('  Das sieht nicht wie ein Schlüssel aus (sk-ant-...).'));
    say(yellow('  Es wurde nichts gespeichert.'));
    return pause();
  }
  await saveToken(dataDir, c.token);
  token = c.token;
  await save();
  say(green('  Gespeichert.'));
  say(dim('  Tipp: Leere jetzt das Terminalfenster, der Schlüssel stand kurz darin.'));
  await pause();
}

async function startClaude() {
  if (!fs.existsSync(P.claude)) {
    say(red(`  Für ${PLATFORMS[KEY].label} ist Claude nicht auf dem Stick.`));
    say(red('  Du kannst es im Menü unter "Mehr" laden (Update).'));
    return pause();
  }
  if (!token) {
    say(yellow('  Du bist noch nicht angemeldet (Menüpunkt 4).'));
    say(dim('  Meldest du dich in Claude selbst an, kann der Login auf diesem'));
    say(dim('  Computer hängen bleiben.'));
    if (!(await confirm('  Trotzdem starten?'))) return;
  }
  const args = [];
  if (settings.browser) {
    if (!browserCurrent(ROOT, KEY)) await ensureBrowser(ROOT, KEY); // declined or offline: the old one still works
    say(dim('  Browser wird vorbereitet (einige Sekunden) ...'));
    const chromium = await prepareBrowser(P.browserArchive, workDir).catch(() => null);
    if (chromium && fs.existsSync(P.mcpCli)) {
      const file = path.join(workDir, 'mcp.json');
      await fsp.writeFile(file, JSON.stringify(mcpConfig({ nodePath: P.node, mcpCli: P.mcpCli, chromiumPath: chromium })));
      args.push('--mcp-config', file);
    } else {
      say(yellow('  Browser nicht verfügbar. Claude startet ohne.'));
    }
  }
  const dir = projectDir();
  await fsp.mkdir(dir, { recursive: true });
  await adoptHistory(dataDir, ROOT, dir).catch((err) => say(yellow(`  Verlauf nicht übernommen: ${err.message}`)));
  say(dim('  Claude startet. Mit /exit kommst du zurück ins Menü.\n'));
  busy = true;
  try {
    running = runClaude({ bin: P.claude, args, cwd: dir, env: claudeEnv({ dataDir, tokenVars: tokenEnv(token) }), copyDir: path.join(workDir, 'bin') });
    await running;
  } catch (err) {
    say(red(`  Konnte Claude nicht starten: ${err.message}`));
  } finally {
    busy = false;
  }
  if (closing) return;
  await save().catch((err) => say(red(`  Zwischenspeichern fehlgeschlagen: ${err.message}`)));
  await pause('\n  Zurück zum Menü mit Enter ...');
}

async function setBackupDir() {
  say('  In welchen Ordner sollen die Backups? Am besten auf eine andere Platte');
  say('  oder in einen Cloud-Ordner.');
  say(dim('  Die Backup-Dateien sind verschlüsselt, ohne dein Passwort nutzlos.'));
  let p = await ask('  Ordner (Pfad einfügen, leer = abbrechen): ');
  if (!p) return false;
  if (p.startsWith('~')) p = path.join(os.homedir(), p.slice(1));
  p = path.resolve(p.replace(/^["']|["']$/g, ''));
  if (!isDir(path.dirname(p))) {
    say(yellow('  Der übergeordnete Ordner existiert nicht.'));
    await pause();
    return false;
  }
  settings.backupDir = p;
  await persist();
  return true;
}

async function backupNow() {
  banner();
  if (!settings.backupDir && !(await setBackupDir())) return;
  try {
    await save();
    const dest = await backupVault(P.vault, settings.backupDir);
    say(green(`  Backup angelegt: ${dest}`));
  } catch (err) {
    say(red(`  Backup fehlgeschlagen: ${err.message}`));
  }
  await pause();
}

async function changePassword() {
  const old = await askHidden('  Aktuelles Passwort: ');
  if (!(await verifyPassword(session, old))) {
    say(yellow('  Falsch.'));
    return pause();
  }
  const a = await askHidden('  Neues Passwort (mindestens 10 Zeichen): ');
  if (a.length < 10) {
    say(yellow('  Zu kurz.'));
    return pause();
  }
  if (a !== (await askHidden('  Noch einmal: '))) {
    say(yellow('  Die beiden Eingaben passen nicht zusammen.'));
    return pause();
  }
  session = await newSession(a);
  await save();
  say(green('  Passwort geändert. Alte Backups gelten weiter mit dem alten Passwort.'));
  await pause();
}

async function updateClaude() {
  say('  Suche neue Version ...');
  try {
    const release = await getClaudeRelease();
    // This system always (so a failed first download can be repeated), others only if already on the stick.
    const keys = new Set([KEY, ...Object.keys(PLATFORMS).filter((k) => fs.existsSync(path.dirname(paths(ROOT, k).claude)))]);
    for (const key of keys) await installClaude(ROOT, key, release);
  } catch (err) {
    say(red(`  Update fehlgeschlagen: ${err.message}`));
  }
  await pause();
}

async function info() {
  banner();
  say(`  Stick-Ordner   ${ROOT}`);
  say(`  System         ${PLATFORMS[KEY].label}`);
  for (const key of Object.keys(PLATFORMS)) {
    const v = await installedClaudeVersion(ROOT, key);
    if (v) say(`  Claude ${v.padEnd(9)}${PLATFORMS[key].label}`);
  }
  try {
    const s = await fsp.statfs(ROOT);
    say(`  Frei           ${((s.bavail * s.bsize) / 1073741824).toFixed(1)} GB`);
  } catch {
    /* not available everywhere */
  }
  say('');
  say(dim(`  ${copyrightLine()}`));
  await pause();
}

async function moreMenu() {
  for (;;) {
    banner();
    say(bold('  Mehr'));
    say(dim(`  ${HELP}`));
    say('');
    const pick = await selectMenu(
      [
        { key: '1', label: 'Passwort ändern' },
        { key: '2', label: 'Backup-Ordner ändern', hint: settings.backupDir ?? 'noch keiner' },
        { key: '3', label: 'Claude laden oder aktualisieren', hint: 'braucht Internet' },
        { key: '4', label: 'Info' },
        { key: '0', label: 'Zurück', gapBefore: true },
      ],
      { initial: lastMore },
    );
    lastMore = ['1', '2', '3', '4', '0'].indexOf(pick);
    if (pick === '0') return;
    if (pick === '1') await changePassword();
    if (pick === '2') await setBackupDir();
    if (pick === '3') await updateClaude();
    if (pick === '4') await info();
  }
}

async function mainMenu() {
  for (;;) {
    banner();
    say(status('Ordner', 'ok', projectDir()));
    say(status('Browser', settings.browser ? 'ok' : 'off', settings.browser ? 'an' : 'aus'));
    say(status('Login', token ? 'ok' : 'warn', token ? 'gespeichert' : 'noch nicht eingerichtet (Punkt 4)'));
    say(status('Backup', settings.backupDir ? 'ok' : 'off', settings.backupDir ?? 'noch nicht eingerichtet'));
    say('');
    say(dim(`  ${HELP}`));
    say('');
    const keys = ['1', '2', '3', '4', '5', '6', '0'];
    const pick = await selectMenu(
      [
        { key: '1', label: 'Claude starten', primary: true },
        { key: '2', label: 'Projektordner wählen' },
        { key: '3', label: 'Browser für Claude', hint: settings.browser ? 'ausschalten' : 'einschalten' },
        { key: '4', label: 'Anmelden', hint: token ? 'neu einrichten' : 'einmalig nötig' },
        { key: '5', label: 'Backup jetzt machen' },
        { key: '6', label: 'Mehr', hint: 'Passwort, Backup-Ordner, Update' },
        { key: '0', label: 'Beenden', hint: 'speichert alles verschlüsselt', gapBefore: true },
      ],
      { initial: lastMain },
    );
    lastMain = keys.indexOf(pick);
    if (pick === '0') return;
    if (pick === '1') await startClaude();
    if (pick === '2') await chooseProject();
    if (pick === '3') await toggleBrowser();
    if (pick === '4') await login();
    if (pick === '5') await backupNow();
    if (pick === '6') await moreMenu();
  }
}

async function main() {
  process.on('SIGINT', () => {
    if (busy) return; // Ctrl+C belongs to Claude while it runs
    shutdown().finally(() => process.exit(130));
  });
  // Closing the window or shutting down must save too. The terminal may be gone by then.
  process.stdout.on('error', () => {});
  for (const signal of ['SIGHUP', 'SIGTERM']) {
    process.on(signal, () => {
      // Claude gets the same signal, give it a moment to finish its files.
      const wait = new Promise((resolve) => setTimeout(resolve, 3000).unref());
      Promise.race([running.catch(() => {}), wait])
        .then(shutdown)
        .finally(() => process.exit(0));
    });
  }
  banner();
  if (!(await ensureClaude(ROOT, KEY))) await pause();
  workDir = await fsp.mkdtemp(path.join(os.tmpdir(), TMP_PREFIX));
  await fsp.chmod(workDir, 0o700);
  await fsp.writeFile(path.join(workDir, 'pid'), String(process.pid));
  dataDir = path.join(workDir, 'data');
  let current = null; // the vault as it was before this run touched it
  try {
    current = await fingerprint(P.vault).catch(() => null);
    await unlock();
    if (current) await markBase(workDir, P.vault);
  } catch (err) {
    say(red(`\n  ${err.message}`));
    await wipeDir(workDir);
    process.exit(1);
  }
  await recoverLeftovers(current);
  settings = await loadSettings(dataDir);
  settings.projectDir = fromStored(ROOT, settings.projectDir);
  token = await loadToken(dataDir);
  try {
    await mainMenu();
  } catch (err) {
    say(red(`\n  Fehler: ${err.message}`));
  }
  await shutdown();
}

main().catch(async (err) => {
  say(red(`\n  Unerwarteter Fehler: ${err.message}`));
  await shutdown();
  process.exit(1);
});
