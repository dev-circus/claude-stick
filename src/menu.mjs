// © 2026 >devcircus_ · www.dev-circus.com · by Patrick B. Stang
// Entry point on the stick: unlocks the vault, shows the menu, starts Claude, saves on exit.

import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PLATFORMS, detectPlatform, paths } from './config.mjs';
import { newSession, sealDir, unsealToDir, verifyPassword, wipeDir } from './vault.mjs';
import { loadSettings, saveSettings, loadToken, saveToken, classifyToken, tokenEnv } from './state.mjs';
import { backupVault } from './backup.mjs';
import { TMP_PREFIX, clearBase, findLeftovers, fingerprint, markBase, vaultId } from './recover.mjs';
import { adoptHistory, cleanPath, folderLabel, fromStored, toStored } from './portable.mjs';
import { MAX_AGE_DAYS, isNewer, latestClaudeVersion, stickAgeDays } from './update.mjs';
import { copyrightLine } from './copyright.mjs';
import { ensureBrowser, ensureClaude } from './setup.mjs';
import { runClaude, claudeEnv, prepareBrowser, mcpConfig } from './runner.mjs';
import { browserCurrent, getClaudeRelease, installClaude, installedClaudeVersion } from './download.mjs';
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
let lastSettings = 0;
let notice = null; // result of the last action, shown once at the top of the next screen
let stickAge = null;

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

function banner(title) {
  clear();
  say(bold(cyan('  CLAUDE-STICK')) + dim(title ? `   ${title}` : ''));
  say(dim('  ═══════════════════════════════════════════════════'));
  if (notice) say(`  ${notice}`);
  if (notice) say('');
  notice = null;
}

const good = (text) => (notice = green(`✓ ${text}`));
const bad = (text) => (notice = yellow(`! ${text}`));
const help = (back = 'Esc zurück') => say(dim(`\n  ↑ ↓ bewegen   Enter wählen${back ? `   ${back}` : ''}\n`));

// --- First start and unlock ----------------------------------------------------------

/** Asks twice for a new password. Returns null if left empty and `optional` is set. */
async function newPassword({ optional = false } = {}) {
  for (;;) {
    const a = await askHidden('  Neues Passwort: ');
    if (!a && optional) return null;
    if (a.length < 10) {
      say(yellow(`  Noch zu kurz (${a.length} von 10 Zeichen). Tipp: ein Satz aus vier Wörtern.`));
      continue;
    }
    if (a === (await askHidden('  Zur Kontrolle noch einmal: '))) return a;
    say(yellow('  Das war nicht zweimal dasselbe. Bitte von vorn.'));
  }
}

async function firstRun() {
  banner('Willkommen');
  say(bold('  Schritt 1 von 2: Passwort festlegen'));
  say('');
  say('  Es schützt deinen Login und deinen Verlauf auf dem Stick.');
  say('  Mindestens 10 Zeichen.');
  say('');
  say(yellow('  Niemand kann es zurücksetzen. Speichere es jetzt im'));
  say(yellow('  Passwortmanager.'));
  say('');
  const password = await newPassword();
  say(dim('  Einen Moment ...'));
  session = await newSession(password);
  await fsp.mkdir(dataDir, { recursive: true, mode: 0o700 });
  await save();
}

async function unlock() {
  let file = P.vault;
  for (let left = 3; left > 0; left--) {
    const pw = await askHidden('  Passwort: ');
    say(dim('  Einen Moment ...'));
    try {
      session = await unsealToDir(file, pw, dataDir);
      return;
    } catch (err) {
      if (err.code === 'WRONG_PASSWORD') {
        if (left > 1) say(yellow(`  Das passt nicht. Noch ${left - 1} ${left === 2 ? 'Versuch' : 'Versuche'}. Ist die Feststelltaste an?`));
      } else if (err.code === 'CORRUPT' && file === P.vault && fs.existsSync(`${P.vault}.bak`)) {
        say(red('  Der Tresor ist beschädigt.'));
        if (await confirm('  Die vorherige Sicherung versuchen?', true)) {
          file = `${P.vault}.bak`;
          left++;
        }
      } else {
        throw err;
      }
    }
  }
  throw new Error('Das Passwort war dreimal falsch. Starte den Stick neu, um es wieder zu versuchen.');
}

// --- Updates --------------------------------------------------------------------------

/** Offers a newer Claude for this system. `check` was started earlier, so this rarely waits. */
async function offerUpdate(check) {
  const [latest, installed] = await Promise.all([check, installedClaudeVersion(ROOT, KEY)]);
  if (!latest || !installed || !isNewer(latest, installed)) return;
  banner('Update');
  say(`  Es gibt eine neue Claude-Version: ${installed} → ${bold(latest)}`);
  say(dim('  Der Download dauert meist ein paar Minuten.'));
  say('');
  if (await confirm('  Jetzt aktualisieren?', true)) await updateClaude([KEY]);
}

async function updateClaude(keys) {
  try {
    const release = await getClaudeRelease();
    let changed = false;
    for (const key of keys) changed = (await installClaude(ROOT, key, release, { log: () => {} })) || changed;
    good(changed ? `Claude ist jetzt auf Version ${release.version}.` : `Claude ist aktuell (${release.version}).`);
  } catch (err) {
    bad(`Update hat nicht geklappt: ${err.message}`);
  }
}

async function updateAll() {
  banner('Update');
  say('  Suche nach Updates ...');
  // This system always (so a failed first download can be repeated), others only if already on the stick.
  const others = Object.keys(PLATFORMS).filter((k) => k !== KEY && fs.existsSync(paths(ROOT, k).claude));
  await updateClaude([KEY, ...others]);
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
  banner('Projekt wechseln');
  await fsp.mkdir(P.projects, { recursive: true });
  const names = (await fsp.readdir(P.projects, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
    .map((d) => d.name)
    .sort((a, b) => a.localeCompare(b, 'de'));
  say(bold('  Woran soll Claude arbeiten?'));
  say(dim('  Projekte auf dem Stick sind nicht verschlüsselt.'));
  help();
  const active = projectDir();
  const items = [
    ...names.map((n, i) => ({
      key: String(i + 1),
      label: n,
      hint: path.join(P.projects, n) === active ? 'aktuell' : '',
    })),
    { key: 'n', label: 'Neues Projekt anlegen', gapBefore: names.length > 0 },
    { key: 'o', label: 'Ordner auf diesem Computer öffnen' },
    { key: '0', label: 'Zurück', gapBefore: true },
  ];
  const current = names.findIndex((n) => path.join(P.projects, n) === active);
  const pick = await selectMenu(items, { initial: Math.max(current, 0) });
  if (pick === '0') return;
  say('');
  if (pick === 'n') {
    const name = (await ask('  Wie soll das Projekt heißen? ')).replace(/[\\/:*?"<>|]/g, '').replace(/[. ]+$/, '').trim();
    if (!name) return;
    if (name.startsWith('.')) return bad('Der Name darf nicht mit einem Punkt anfangen.');
    settings.projectDir = path.join(P.projects, name);
    await fsp.mkdir(settings.projectDir, { recursive: true });
  } else if (pick === 'o') {
    say(dim('  Tipp: Zieh den Ordner einfach in dieses Fenster.'));
    const p = cleanPath(await ask('  Ordner: '));
    if (!p) return;
    if (!isDir(p)) return bad('Diesen Ordner gibt es nicht.');
    settings.projectDir = path.resolve(p);
  } else {
    settings.projectDir = path.join(P.projects, names[Number(pick) - 1]);
  }
  await persist();
  lastMain = 0;
  good(`Projekt: ${folderLabel(ROOT, settings.projectDir)}`);
}

async function toggleBrowser() {
  if (!settings.browser) {
    banner('Browser');
    if (!(await ensureBrowser(ROOT, KEY))) return bad('Der Browser bleibt aus.');
  }
  settings.browser = !settings.browser;
  await persist();
  good(settings.browser ? 'Claude kann jetzt einen Browser benutzen.' : 'Browser ausgeschaltet.');
}

/** Returns true once a login key is stored. */
async function login({ title = 'Bei Claude anmelden' } = {}) {
  banner('Anmelden');
  say(bold(`  ${title}`));
  say('');
  say('  1. Dein Browser öffnet sich. Melde dich dort an.');
  say('  2. Danach steht hier ein langer Schlüssel (sk-ant-...).');
  say('  3. Kopiere ihn und füge ihn unten ein.');
  say('');
  say(dim('  Das ist nur einmal nötig. Der Schlüssel liegt verschlüsselt'));
  say(dim('  auf dem Stick. Geht der Stick verloren, widerrufe ihn in den'));
  say(dim('  Einstellungen deines Claude-Kontos.'));
  say('');
  if (!fs.existsSync(P.claude)) {
    bad('Claude fehlt noch. Einstellungen → Nach Updates suchen.');
    return false;
  }
  await ask('  Bereit? Weiter mit Enter ... ');
  const dir = projectDir();
  await fsp.mkdir(dir, { recursive: true });
  busy = true;
  try {
    running = runClaude({ bin: P.claude, args: ['setup-token'], cwd: dir, env: claudeEnv({ dataDir }), copyDir: path.join(workDir, 'bin') });
    await running;
  } catch (err) {
    bad(`Claude ließ sich nicht starten: ${err.message}`);
    return false;
  } finally {
    busy = false;
  }
  if (closing) return false;
  for (;;) {
    say('');
    say(dim('  Beim Einfügen siehst du nichts, das ist Absicht. Leer lassen bricht ab.'));
    const pasted = await askHidden('  Schlüssel einfügen, dann Enter: ', { paste: true });
    if (!pasted.trim()) {
      bad('Anmeldung abgebrochen.');
      return false;
    }
    const c = classifyToken(pasted);
    if (c) {
      await saveToken(dataDir, c.token);
      token = c.token;
      await save();
      good('Angemeldet. Du kannst jetzt loslegen.');
      return true;
    }
    say(yellow('  Das ist kein vollständiger Schlüssel. Er beginnt mit sk-ant-'));
  }
}

async function startClaude() {
  if (!fs.existsSync(P.claude)) {
    if (!(await ensureClaude(ROOT, KEY))) return bad('Ohne Internet lässt sich Claude nicht laden.');
  }
  if (!token && !(await login())) {
    if (closing) return;
    say('');
    say(dim('  Ohne gespeicherten Login fragt Claude selbst danach. Der Login'));
    say(dim('  kann dann auf diesem Computer zurückbleiben.'));
    if (!(await confirm('  Trotzdem starten?'))) return;
  }
  notice = null;
  clear();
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
  let failed = null;
  try {
    running = runClaude({ bin: P.claude, args, cwd: dir, env: claudeEnv({ dataDir, tokenVars: tokenEnv(token) }), copyDir: path.join(workDir, 'bin') });
    const { code } = await running;
    if (code) failed = `Claude wurde mit einem Fehler beendet (Code ${code}).`;
  } catch (err) {
    failed = `Claude ließ sich nicht starten: ${err.message}`;
  } finally {
    busy = false;
  }
  if (closing) return;
  // The next screen clears the window, so keep Claude's own error message readable first.
  if (failed) await pause(`\n  ${failed} Weiter mit Enter ...`);
  try {
    await save();
    good('Alles gespeichert.');
  } catch (err) {
    bad(`Speichern hat nicht geklappt: ${err.message}. Steckt der Stick noch?`);
  }
}

async function setBackupDir() {
  banner('Backup');
  say('  Wohin sollen die Sicherungen? Gut ist ein Cloud-Ordner oder');
  say('  eine andere Platte. Sie sind mit deinem Passwort verschlüsselt.');
  say('');
  say(dim('  Tipp: Zieh den Ordner einfach in dieses Fenster. Leer = abbrechen.'));
  const typed = cleanPath(await ask('  Ordner: '));
  if (!typed) return false;
  const p = path.resolve(typed);
  if (!isDir(path.dirname(p))) {
    bad('Diesen Ordner gibt es nicht.');
    return false;
  }
  settings.backupDir = p;
  await persist();
  good('Backup-Ordner gespeichert. Gesichert wird bei jedem Beenden.');
  return true;
}

async function backupNow() {
  if (!settings.backupDir && !(await setBackupDir())) return;
  try {
    await save();
    await backupVault(P.vault, settings.backupDir);
    good(`Backup liegt in ${folderLabel(ROOT, settings.backupDir)}`);
  } catch (err) {
    bad(`Backup hat nicht geklappt: ${err.message}`);
  }
}

async function changePassword() {
  banner('Passwort ändern');
  say(dim('  Leer lassen bricht ab.'));
  const old = await askHidden('  Aktuelles Passwort: ');
  if (!old) return;
  if (!(await verifyPassword(session, old))) return bad('Das aktuelle Passwort war falsch. Nichts geändert.');
  const password = await newPassword({ optional: true });
  if (!password) return;
  session = await newSession(password);
  await save();
  good('Passwort geändert. Alte Backups behalten das alte Passwort.');
}

async function info() {
  banner('Info');
  say(`  Stick-Ordner   ${ROOT}`);
  say(`  System         ${PLATFORMS[KEY].label}`);
  if (stickAge !== null) say(`  Stick gebaut   ${stickAge === 0 ? 'heute' : stickAge === 1 ? 'gestern' : `vor ${stickAge} Tagen`}`);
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
  say('');
  await pause('  Zurück mit Enter ...');
}

async function settingsMenu() {
  const actions = { 1: toggleBrowser, 2: login, 3: backupNow, 4: setBackupDir, 5: changePassword, 6: updateAll, 7: info };
  for (;;) {
    banner('Einstellungen');
    const version = await installedClaudeVersion(ROOT, KEY);
    help();
    const pick = await selectMenu(
      [
        { key: '1', label: 'Browser für Claude', hint: settings.browser ? 'an' : 'aus' },
        { key: '2', label: token ? 'Neu anmelden' : 'Anmelden', hint: token ? 'angemeldet' : '' },
        { key: '3', label: 'Backup jetzt machen', gapBefore: true },
        { key: '4', label: 'Backup-Ordner', hint: settings.backupDir ? folderLabel(ROOT, settings.backupDir) : 'keiner' },
        { key: '5', label: 'Passwort ändern' },
        { key: '6', label: 'Nach Updates suchen', hint: version ? `Claude ${version}` : '', gapBefore: true },
        { key: '7', label: 'Info' },
        { key: '0', label: 'Zurück', gapBefore: true },
      ],
      { initial: lastSettings },
    );
    lastSettings = pick === '0' ? 0 : Number(pick) - 1;
    if (pick === '0') return;
    await actions[pick]();
  }
}

/** Only what needs attention gets a line here, so the menu stays calm. */
function hints() {
  if (settings.projectDir && !isDir(settings.projectDir)) {
    say(yellow('  Dein letztes Projekt liegt nicht auf diesem Computer.'));
  }
  if (stickAge !== null && stickAge > MAX_AGE_DAYS) {
    say(yellow(`  Der Stick ist ${stickAge} Tage alt. Neue Version:`));
    say(yellow('  github.com/dev-circus/claude-stick'));
  }
}

async function mainMenu() {
  for (;;) {
    banner(PLATFORMS[KEY].label);
    say(status('Projekt', 'ok', folderLabel(ROOT, projectDir())));
    say(token ? status('Login', 'ok', 'angemeldet') : status('Login', 'warn', 'fehlt noch'));
    say(settings.backupDir ? status('Backup', 'ok', 'bei jedem Beenden') : status('Backup', 'off', 'aus'));
    hints();
    help('');
    const pick = await selectMenu(
      [
        { key: '1', label: token ? 'Claude starten' : 'Anmelden und Claude starten', primary: true },
        { key: '2', label: 'Projekt wechseln' },
        { key: '3', label: 'Einstellungen' },
        { key: '0', label: 'Beenden', hint: 'speichert alles', gapBefore: true },
      ],
      { initial: lastMain, esc: false }, // Esc must not end the program by accident
    );
    lastMain = ['1', '2', '3', '0'].indexOf(pick);
    if (pick === '0') return;
    if (pick === '1') await startClaude();
    if (pick === '2') await chooseProject();
    if (pick === '3') await settingsMenu();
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
  banner(PLATFORMS[KEY].label);
  if (!(await ensureClaude(ROOT, KEY))) await pause();
  const latest = latestClaudeVersion(); // runs while the password is typed
  const isNew = !fs.existsSync(P.vault);
  workDir = await fsp.mkdtemp(path.join(os.tmpdir(), TMP_PREFIX));
  await fsp.chmod(workDir, 0o700);
  await fsp.writeFile(path.join(workDir, 'pid'), String(process.pid));
  dataDir = path.join(workDir, 'data');
  let current = null; // the vault as it was before this run touched it
  try {
    current = await fingerprint(P.vault).catch(() => null);
    await (isNew ? firstRun() : unlock());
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
  stickAge = await stickAgeDays(ROOT);
  try {
    await offerUpdate(latest);
    if (isNew && !token) await login({ title: 'Schritt 2 von 2: Bei Claude anmelden' });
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
