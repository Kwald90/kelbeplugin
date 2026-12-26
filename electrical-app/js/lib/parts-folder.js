// Parts & prices: watch a folder on this computer (docs/office/supplier-invoices.md). Two ways:
//  - this browser (Chrome or Edge on a computer): the person picks a folder once and Fishtape looks in it
//    every minute while it is open. The folder's handle stays on this device, for this company only.
//  - the Windows helper (folderScript below): a small PowerShell script with its own key that keeps working
//    when Fishtape is closed.
// Files are only read and sent, never moved, changed or deleted. The server knows a file it already has.
import { addFiles } from './parts-inbox-ui.js';

const DB = 'fishtape-folder', FLAG = 'ft.folder';
const EVERY = 60_000, SETTLED = 8_000;
const TAKES = /\.(pdf|xlsx|xlsm|csv|jpe?g|png)$/i;
const MAX = 10 * 1024 * 1024;

export const canWatch = () => typeof globalThis.showDirectoryPicker === 'function';

const idb = (mode, fn) => new Promise((resolve, reject) => {
  const open = indexedDB.open(DB, 1);
  open.onupgradeneeded = () => open.result.createObjectStore('kv');
  open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const tx = open.result.transaction('kv', mode);
    const r = fn(tx.objectStore('kv'));
    tx.oncomplete = () => { open.result.close(); resolve(r?.result); };
    tx.onerror = () => { open.result.close(); reject(tx.error); };
  };
});
/** Folder handles kept on this device (lib/parts-copy.js keeps its own here too). */
export const kvGet = (key) => idb('readonly', (s) => s.get(key)).catch(() => null);
export const kvSet = (key, v) => idb('readwrite', (s) => (v ? s.put(v, key) : s.delete(key)));
const load = () => kvGet('watch');
const save = (v) => kvSet('watch', v);

const W = { tenant: null, state: 'off', name: null, last: null, sent: 0, message: null, timer: null, busy: false, subs: new Set() };
const tell = () => { for (const f of W.subs) f(); };
/** { state: off | watching | paused | error, name, last, sent, message } */
export const folderStatus = () => ({ state: W.state, name: W.name, last: W.last, sent: W.sent, message: W.message });
export function onFolder(fn) { W.subs.add(fn); return () => W.subs.delete(fn); }
/** Has a folder been picked on this device (cheap: no database opened)? */
export const folderPicked = () => { try { return Boolean(localStorage.getItem(FLAG)); } catch { return false; } };

async function* filesIn(dir, depth = 0) {
  for await (const e of dir.values()) {
    if (e.name.startsWith('.') || e.name.startsWith('~$')) continue;
    if (e.kind === 'file') { if (TAKES.test(e.name)) yield e; } else if (depth < 3) yield* filesIn(e, depth + 1);
  }
}

async function scan() {
  clearTimeout(W.timer);
  if (W.busy || W.state !== 'watching') return;
  W.busy = true;
  try {
    const v = await load();
    if (!v || v.tenant !== W.tenant) { W.state = 'off'; return; }
    const seen = new Set(v.seen || []), fresh = [], keys = [];
    for await (const e of filesIn(v.handle)) {
      const f = await e.getFile();
      const k = `${f.name}|${f.size}|${f.lastModified}`;
      // A file still being copied in settles first; a big one is left alone.
      if (seen.has(k) || !f.size || f.size > MAX || Date.now() - f.lastModified < SETTLED) continue;
      fresh.push(f); keys.push(k);
      if (fresh.length >= 100) break;
    }
    if (fresh.length) {
      const done = await addFiles(fresh);
      done.forEach((r, i) => { if (r.status !== 'error') { seen.add(keys[i]); if (r.status === 'sent') W.sent++; } });
      const now = await load();
      if (now?.tenant === W.tenant) await save({ ...now, seen: [...seen].slice(-20_000) });
    }
    W.last = Date.now(); W.message = null;
  } catch (e) {
    if (e?.name === 'NotAllowedError') W.state = 'paused';
    else if (e?.name === 'NotFoundError') { W.state = 'error'; W.message = 'The folder was moved or deleted.'; } else W.message = 'Couldn’t read the folder. Trying again soon.';
  } finally {
    W.busy = false; tell();
    if (W.state === 'watching') W.timer = setTimeout(scan, EVERY);
  }
}

/** Pick up where this device left off for this company. The browser may ask again: then it is 'paused'. */
export async function resumeFolder(tenant) {
  if (!canWatch() || !tenant || (W.tenant === tenant && W.state === 'watching')) return;
  const v = await load();
  if (!v?.handle || v.tenant !== tenant) return;
  W.tenant = tenant; W.name = v.handle.name;
  W.state = (await v.handle.queryPermission({ mode: 'read' }).catch(() => 'prompt')) === 'granted' ? 'watching' : 'paused';
  tell(); scan();
}

/** After a tap: ask the browser for the folder again. */
export async function allowFolder() {
  const v = await load();
  if (!v?.handle) return false;
  const ok = (await v.handle.requestPermission({ mode: 'read' }).catch(() => 'denied')) === 'granted';
  if (ok) { W.state = 'watching'; W.message = null; tell(); scan(); }
  return ok;
}

/** Pick the folder. `existing: false` leaves what is already in it alone and takes only new files. */
export async function pickFolder(tenant, { ask } = {}) {
  let handle;
  try { handle = await globalThis.showDirectoryPicker({ id: 'fishtape-invoices', mode: 'read' }); } catch (e) { if (e?.name === 'AbortError') return false; throw e; }
  const keys = [];
  for await (const e of filesIn(handle)) { const f = await e.getFile(); keys.push(`${f.name}|${f.size}|${f.lastModified}`); if (keys.length >= 20_000) break; }
  let seen = [];
  if (keys.length && ask) { const all = await ask(keys.length); if (all === null) return false; if (!all) seen = keys; }
  await save({ tenant, handle, seen });
  try { localStorage.setItem(FLAG, '1'); } catch { /* private mode */ }
  Object.assign(W, { tenant, name: handle.name, state: 'watching', sent: 0, last: null, message: null });
  tell(); scan();
  return true;
}

export async function stopFolder() {
  clearTimeout(W.timer);
  await save(null).catch(() => {});
  try { localStorage.removeItem(FLAG); } catch { /* private mode */ }
  Object.assign(W, { state: 'off', name: null, last: null, sent: 0, message: null });
  tell();
}

// ---- the Windows helper ---------------------------------------------------------------------------------

export const SCRIPT_NAME = 'Fishtape invoice folder.ps1';
/**
 * The helper's script for one Fishtape address. Run once, it asks for the folder and the key, keeps the key
 * encrypted for this Windows user, and adds a task that looks in the folder every 5 minutes.
 */
export function folderScript(origin) {
  if (!/^https?:\/\/[A-Za-z0-9.:-]+$/.test(origin)) throw new Error('bad address');
  const lines = String.raw`# Fishtape invoice folder
# Sends supplier invoices from a folder on this computer to Fishtape (Parts & prices).
#   Set up:   right-click this file, Run with PowerShell
#   Remove:   powershell -ExecutionPolicy Bypass -File "Fishtape invoice folder.ps1" -Remove
# Files are read and sent, never moved, changed or deleted. The key can only add invoices: it can't read
# anything from Fishtape. It is kept encrypted for this Windows user only.
param([switch]$Run, [switch]$Remove, [string]$Home2 = (Join-Path $env:LOCALAPPDATA 'Fishtape'))
$ErrorActionPreference = 'Stop'
$Server = '__SERVER__'
$TaskName = 'Fishtape invoice folder'
$ConfigFile = Join-Path $Home2 'invoice-folder.json'
$SentFile = Join-Path $Home2 'invoice-folder-sent.txt'
$LogFile = Join-Path $Home2 'invoice-folder.log'
$Types = '.pdf', '.xlsx', '.xlsm', '.csv', '.jpg', '.jpeg', '.png'
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

function Write-Log([string]$Text) {
  if ((Test-Path -LiteralPath $LogFile) -and (Get-Item -LiteralPath $LogFile).Length -gt 1MB) { Remove-Item -LiteralPath $LogFile }
  Add-Content -LiteralPath $LogFile -Value ((Get-Date -Format 'yyyy-MM-dd HH:mm:ss') + '  ' + $Text) -Encoding UTF8
}

function Send-Invoice([string]$Path, [string]$Key) {
  $headers = @{ Authorization = "Bearer $Key"; 'x-file-name' = [Uri]::EscapeDataString([IO.Path]::GetFileName($Path)) }
  try {
    $bytes = [IO.File]::ReadAllBytes($Path)
    $null = Invoke-WebRequest -Uri "$Server/api/v1/supplier-invoices/folder" -Method Post -Headers $headers -Body $bytes -ContentType 'application/octet-stream' -UseBasicParsing -TimeoutSec 120
    return 200
  } catch [Net.WebException] {
    if ($_.Exception.Response) { return [int]$_.Exception.Response.StatusCode }
    return 0
  } catch [IO.IOException] { return -1 }
}

function Invoke-Scan {
  $config = Get-Content -LiteralPath $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
  if (-not (Test-Path -LiteralPath $config.folder)) { Write-Log "The folder is gone: $($config.folder)"; return }
  $secure = ConvertTo-SecureString $config.key
  $key = (New-Object Management.Automation.PSCredential('key', $secure)).GetNetworkCredential().Password
  $sent = @{}
  if (Test-Path -LiteralPath $SentFile) { Get-Content -LiteralPath $SentFile -Encoding UTF8 | ForEach-Object { $sent[$_] = $true } }
  $files = Get-ChildItem -LiteralPath $config.folder -File -Recurse -Depth 3 | Where-Object { $Types -contains $_.Extension.ToLower() -and $_.Length -gt 0 -and $_.LastWriteTimeUtc -lt (Get-Date).ToUniversalTime().AddSeconds(-10) -and -not $_.Name.StartsWith('~$') }
  foreach ($f in $files) {
    $id = "$($f.FullName)|$($f.Length)|$($f.LastWriteTimeUtc.Ticks)"
    if ($sent.ContainsKey($id)) { continue }
    if ($f.Length -gt 10MB) { Write-Log "Too big (over 10 MB), skipped: $($f.Name)"; Add-Content -LiteralPath $SentFile -Value $id -Encoding UTF8; continue }
    $code = Send-Invoice $f.FullName $key
    if ($code -eq 200) { Write-Log "Sent: $($f.Name)"; Add-Content -LiteralPath $SentFile -Value $id -Encoding UTF8 }
    elseif ($code -eq 401) { Write-Log 'Fishtape refused the key. Make a new one in Parts & prices > Setup and run this file again.'; return }
    elseif ($code -eq 400 -or $code -eq 413 -or $code -eq 415 -or $code -eq 422) { Write-Log "Not an invoice Fishtape can take, skipped: $($f.Name)"; Add-Content -LiteralPath $SentFile -Value $id -Encoding UTF8 }
    elseif ($code -eq -1) { Write-Log "In use, trying again later: $($f.Name)" }
    else { Write-Log "Can't send right now ($code). Trying again in 5 minutes."; return }
    Start-Sleep -Milliseconds 1100
  }
}

if ($Run) { try { Invoke-Scan } catch { Write-Log "Problem: $($_.Exception.Message)" }; exit }

if ($Remove) {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  foreach ($f in $ConfigFile, $SentFile, $LogFile, (Join-Path $Home2 'invoice-folder.ps1')) { if (Test-Path -LiteralPath $f) { Remove-Item -LiteralPath $f } }
  Write-Host 'Removed. Your invoices were not touched. You can also stop the key in Parts & prices > Setup.'
  exit
}

Write-Host ''
Write-Host 'Fishtape invoice folder' -ForegroundColor Yellow
Write-Host "Sends invoices from a folder on this computer to $Server"
Write-Host ''
Add-Type -AssemblyName System.Windows.Forms
$pick = New-Object Windows.Forms.FolderBrowserDialog
$pick.Description = 'Which folder do your supplier invoices go in?'
if ($pick.ShowDialog() -ne 'OK') { Write-Host 'Nothing was set up.'; Read-Host 'Press Enter to close'; exit }
$secret = Read-Host 'Paste the key from Parts & prices > Setup, then press Enter' -AsSecureString
$plain = (New-Object Management.Automation.PSCredential('key', $secret)).GetNetworkCredential().Password.Trim()
if ($plain -notmatch '^ftf_[A-Za-z0-9_-]{40,60}$') { Write-Host 'That is not a folder key. It starts with ftf_' -ForegroundColor Red; Read-Host 'Press Enter to close'; exit }
$null = New-Item -ItemType Directory -Force -Path $Home2
$encrypted = ConvertTo-SecureString $plain -AsPlainText -Force | ConvertFrom-SecureString
@{ folder = $pick.SelectedPath; key = $encrypted } | ConvertTo-Json | Set-Content -LiteralPath $ConfigFile -Encoding UTF8
$script = Join-Path $Home2 'invoice-folder.ps1'
Copy-Item -LiteralPath $PSCommandPath -Destination $script -Force
$action = New-ScheduledTaskAction -Execute 'powershell.exe' -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File ""$script"" -Run"
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1) -RepetitionInterval (New-TimeSpan -Minutes 5)
$options = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew
$null = Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $options -Force
Write-Host ''
Write-Host "Done. New invoices in $($pick.SelectedPath) show up in Parts & prices within 5 minutes." -ForegroundColor Green
Write-Host "What it did is written in $LogFile"
Read-Host 'Press Enter to close'
`;
  // Windows PowerShell reads a file without a mark as ANSI, and wants Windows line ends.
  return `﻿${lines.replace('__SERVER__', origin).replace(/\n/g, '\r\n')}`;
}
