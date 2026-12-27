// Local OpenChamber 2.12.1 host patch for the Kanban Board extension.
//
// Problems:
// 1. Guest panels call host.openSession(sessionId), which OpenChamber routes
//    through openGuestSession -> setCurrentSession(). With session tabs enabled,
//    a newly opened session lands in OpenChamber's single preview tab and
//    replaces the previous one. OpenChamber's own "Open in > New tab" action
//    calls pinTab() first, but the guest API does not expose pinTab/newTab.
//    This patch makes openGuestSession call pinTab(id) before
//    setCurrentSession, so every session opened from an extension is pinned
//    into its own header tab.
// 2. OpenChamber's guest API has no call to close a session tab either. The
//    Kanban Board panel asks the host to close a linked session's tab when its
//    card moves from Review to Done by posting a `kb-close-session-tab` message
//    on the SDK channel. This patch handles that message in PluginPane and
//    closes the tab (switching away first when it is the active tab).
//
// Because OpenChamber serves hashed JS with an immutable cache header, every
// JS file whose contents change is published under a new `-kb-<tag>.js`
// filename (tagged with a hash of this script, so changing the patch changes
// the filename) and every reference to it is rewritten (transitively), while
// the no-cache HTML entry files are updated in place.
//
// Usage (from the repo root): bun scripts/patch-openchamber-newtab.ts
// After an OpenChamber update, run it again to re-apply.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dir, '..');
const stateDir = path.join(root, '.scratch', 'openchamber-patch');
const backupDir = path.join(stateDir, 'backup');
const manifestPath = path.join(stateDir, 'manifest.json');

const webDist = process.argv[2] || path.join(
  process.env.LOCALAPPDATA || '',
  'Programs', '@openchamberelectron', 'resources', 'web-dist',
);
const assetsDir = path.join(webDist, 'assets');
const patchTag = createHash('sha256').update(fs.readFileSync(import.meta.filename)).digest('base64url').slice(0, 8);
const patchedNameOf = (oldName: string) => `${oldName.slice(0, -3)}-kb-${patchTag}.js`;

const oldChunk = 'workspace-C4oAqidg.js';
const importNeedle = 'yp as de}from"./useProjectsStore-Bzj04sjB.js";';
const callNeedle = 'tn(e2,t2),C.getState().setCurrentSession(e2,i2.directory)';
const patchedImport = 'yp as de,Rl as kbTabs}from"./useProjectsStore-Bzj04sjB.js";';
const patchedCall = 'tn(e2,t2),kbTabs.getState().pinTab(e2),C.getState().setCurrentSession(e2,i2.directory)';

const oldPluginChunk = 'PluginPane-BX1wjABU.js';
const pluginImportNeedle = 'xf as un}from"./useProjectsStore-Bzj04sjB.js";';
const pluginImportPatched = 'xf as un,Rl as kbTabs,_l as kbCloseTab}from"./useProjectsStore-Bzj04sjB.js";';
const pluginHandlerNeedle = 'let oe2=re.safeParse(f4.data);if(!oe2.success){let e4=dr(f4.data);e4&&Y2(e4);return}';
const pluginHandlerPatched = [
  'if(f4.data&&typeof f4.data===`object`&&f4.data.channel===`openchamber.sdk`&&f4.data.type===`kb-close-session-tab`){',
  'if(!c3&&H()===l3&&!(a2&&!a2.isActive())&&!(ra2.current&&!ra2.current())&&G2.current===`kanban-board`){',
  'let kbSid=f4.data.payload&&f4.data.payload.sessionId;',
  'if(typeof kbSid===`string`&&kbSid.length>0&&kbSid.length<=1024){',
  'let kbState=kbTabs.getState();kbState.tabIds.includes(kbSid)?kbCloseTab(kbSid):kbState.removeTabs([kbSid])',
  '}}return}',
  pluginHandlerNeedle,
].join('');

type PatchManifest = { generated?: string[] };

const toPosix = (value: string) => value.split(path.sep).join('/');

const walkFiles = (dir: string, out: string[] = []): string[] => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkFiles(full, out);
    else if (entry.isFile()) out.push(full);
  }
  return out;
};

const restore = (): boolean => {
  if (!fs.existsSync(manifestPath) || !fs.existsSync(backupDir)) return false;
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as PatchManifest;
  if (!manifest.generated?.some((rel) => fs.existsSync(path.join(webDist, rel)))) return false;
  for (const file of walkFiles(backupDir)) {
    const rel = path.relative(backupDir, file);
    const dest = path.join(webDist, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(file, dest);
  }
  for (const rel of manifest.generated) {
    const full = path.join(webDist, rel);
    if (fs.existsSync(full)) fs.unlinkSync(full);
  }
  fs.rmSync(backupDir, { recursive: true, force: true });
  fs.rmSync(manifestPath, { force: true });
  console.log('Restored original OpenChamber files from the previous patch backup');
  return true;
};

if (!fs.existsSync(assetsDir)) {
  console.error(`OpenChamber web assets not found: ${assetsDir}`);
  process.exit(1);
}

restore();
if (fs.existsSync(manifestPath)) fs.rmSync(manifestPath, { force: true });
if (fs.existsSync(backupDir)) fs.rmSync(backupDir, { recursive: true, force: true });

const chunkPath = path.join(assetsDir, oldChunk);
const pluginChunkPath = path.join(assetsDir, oldPluginChunk);
if (!fs.existsSync(chunkPath)) {
  console.error(`OpenChamber chunk not found: ${chunkPath}`);
  process.exit(1);
}
if (!fs.existsSync(pluginChunkPath)) {
  console.error(`OpenChamber plugin host chunk not found: ${pluginChunkPath}`);
  process.exit(1);
}
const originalChunk = fs.readFileSync(chunkPath, 'utf8');
const originalPluginChunk = fs.readFileSync(pluginChunkPath, 'utf8');
if (
  originalChunk.includes(patchedCall)
  && originalChunk.includes(patchedImport)
  && originalPluginChunk.includes(pluginImportPatched)
  && originalPluginChunk.includes(pluginHandlerPatched)
) {
  console.log('Already patched (no original chunks to patch). Nothing to do.');
  process.exit(0);
}
if (originalChunk.split(importNeedle).length !== 2 || originalChunk.split(callNeedle).length !== 2) {
  console.error('OpenChamber build does not match the 2.12.1 workspace patch anchors; not patching.');
  process.exit(1);
}
if (
  originalPluginChunk.split(pluginImportNeedle).length !== 2
  || originalPluginChunk.split(pluginHandlerNeedle).length !== 2
) {
  console.error('OpenChamber build does not match the 2.12.1 plugin host patch anchors; not patching.');
  process.exit(1);
}

const allFiles = walkFiles(webDist);
const jsFiles = allFiles.filter((file) => file.endsWith('.js'));
const htmlFiles = allFiles.filter((file) => file.endsWith('.html'));
const relOf = (file: string) => toPosix(path.relative(webDist, file));
const basenameOf = (file: string) => path.basename(file);

const baseNames = new Set<string>();
for (const file of jsFiles) {
  const name = basenameOf(file);
  if (baseNames.has(name)) {
    console.error(`Duplicate JS basename, cannot rewrite safely: ${name}`);
    process.exit(1);
  }
  baseNames.add(name);
}
const textByFile = new Map<string, string>(allFiles.map((file) => [file, fs.readFileSync(file, 'utf8')]));
const findFile = new Map<string, string>(jsFiles.map((file) => [basenameOf(file), file]));

// 1. Build the transitive rename map. Any JS file whose text must change gets a new filename.
const mapping = new Map<string, string>([
  [oldChunk, patchedNameOf(oldChunk)],
  [oldPluginChunk, patchedNameOf(oldPluginChunk)],
]);
const usedNames = new Set<string>(mapping.values());
for (;;) {
  let added = 0;
  for (const file of jsFiles) {
    const name = basenameOf(file);
    if (mapping.has(name) || usedNames.has(name)) continue;
    const text = textByFile.get(file) ?? '';
    let needsChange = false;
    for (const oldName of mapping.keys()) {
      if (text.includes(oldName)) {
        needsChange = true;
        break;
      }
    }
    if (!needsChange) continue;
    const stem = name.slice(0, -3);
    let next = `${stem}-kb-${patchTag}.js`;
    let suffix = 1;
    while (usedNames.has(next) || baseNames.has(next)) next = `${stem}-kb-${patchTag}-${++suffix}.js`;
    mapping.set(name, next);
    usedNames.add(next);
    added += 1;
  }
  if (added === 0) break;
}

const replaceAll = (text: string, replacements: Map<string, string>): string => {
  let out = text;
  for (const [from, to] of replacements) out = out.split(from).join(to);
  return out;
};

const patchChunkText = (oldName: string, text: string): string => {
  if (oldName === oldChunk) {
    return text.replace(importNeedle, patchedImport).replace(callNeedle, patchedCall);
  }
  if (oldName === oldPluginChunk) {
    return text.replace(pluginImportNeedle, pluginImportPatched).replace(pluginHandlerNeedle, pluginHandlerPatched);
  }
  return text;
};

// 2. Back up every file we are about to touch, then write the patched tree.
const backupOf = (file: string): void => {
  const rel = relOf(file);
  const dest = path.join(backupDir, rel);
  if (fs.existsSync(dest)) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.copyFileSync(file, dest);
};

const generated: string[] = [];
for (const [oldName, newName] of mapping) {
  const oldPath = findFile.get(oldName);
  if (!oldPath) {
    console.error(`Mapped chunk not found on disk: ${oldName}`);
    process.exit(1);
  }
  const newPath = path.join(path.dirname(oldPath), newName);
  backupOf(oldPath);
  const originalText = textByFile.get(oldPath) ?? '';
  const patchedText = patchChunkText(oldName, originalText);
  fs.writeFileSync(newPath, replaceAll(patchedText, mapping), 'utf8');
  fs.unlinkSync(oldPath);
  generated.push(relOf(newPath));
}

for (const htmlFile of htmlFiles) {
  const text = textByFile.get(htmlFile) ?? '';
  let needsChange = false;
  for (const oldName of mapping.keys()) {
    if (text.includes(oldName)) {
      needsChange = true;
      break;
    }
  }
  if (!needsChange) continue;
  backupOf(htmlFile);
  fs.writeFileSync(htmlFile, replaceAll(text, mapping), 'utf8');
}

// 3. Verify no stale references remain and every generated target exists.
const mappingKeys = [...mapping.keys()];
const problems: string[] = [];
for (const file of walkFiles(webDist)) {
  if (!/\.(js|html)$/.test(file)) continue;
  const text = fs.readFileSync(file, 'utf8');
  for (const oldName of mappingKeys) {
    if (text.includes(oldName)) problems.push(`${relOf(file)} still references ${oldName}`);
  }
}
for (const rel of generated) {
  if (!fs.existsSync(path.join(webDist, rel))) problems.push(`missing ${rel}`);
}
if (problems.length > 0) {
  console.error('Patch verification failed:\n' + problems.join('\n'));
  process.exit(1);
}

fs.mkdirSync(stateDir, { recursive: true });
fs.writeFileSync(manifestPath, JSON.stringify({ generated }, null, 2));
console.log(`Patched ${relOf(chunkPath)} and ${relOf(pluginChunkPath)} and rewrote ${mapping.size - 2} dependent modules (${mapping.size} renamed JS files).`);
console.log('Updated HTML entries:', htmlFiles.map(relOf).join(', '));
console.log('Done. Reload the OpenChamber window (Ctrl+R) or restart OpenChamber.');
