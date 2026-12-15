import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { readDocument, signingKey } from "./signedDocuments";
import { edition, type Edition } from "./edition";

export const updateBlockSize = 1024 * 1024;
const maxPackage = 512 * 1024 * 1024;
const hex = /^[a-f0-9]{64}$/;
const versionPattern = /^(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})\.(0|[1-9]\d{0,4})$/;
const approvedRedirects = new Set(["release-assets.githubusercontent.com", "objects.githubusercontent.com"]);
export const hashBuffer = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
export interface ReleaseManifest {
  version: string;
  notes: string;
  file: string;
  size: number;
  sha256: string;
  blocks?: string[];
}

export function validateManifest(data: any, target: Edition = edition): ReleaseManifest {
  if (data?.schema !== 1 || data.product !== target.appId || data.platform !== "win32-x64" ||
      !versionPattern.test(data.version) || data.file !== target.installer.replace("${version}", data.version) ||
      !Number.isSafeInteger(data.size) || data.size < 256 || data.size > maxPackage ||
      !hex.test(data.sha256) || typeof data.notes !== "string" || data.notes.length > 12000 ||
      (data.blocks !== undefined && (!Array.isArray(data.blocks) || data.blocks.length !== Math.ceil(data.size / updateBlockSize) ||
        !data.blocks.every((entry: unknown) => typeof entry === "string" && hex.test(entry))))) throw new Error("Invalid Cashi release manifest");
  return data;
}

export function isNewer(current: string, latest: string) {
  const installed = current.split(".").map(Number);
  const available = latest.split(".").map(Number);
  const first = installed.findIndex((item, index) => item !== available[index]);
  return first >= 0 && available[first] > installed[first];
}

function httpsUrl(value: string) {
  const url = new URL(value);
  if (url.protocol !== "https:" || url.username || url.password || url.hash) throw new Error("Release source must use HTTPS without credentials");
  return url;
}

export function assetFor(source: URL, manifest: ReleaseManifest, target: Edition = edition) {
  if (source.hostname === "github.com") {
    const repo = /^\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/releases\/latest\/download\/([^/]+)$/.exec(source.pathname);
    if (!repo || source.search || source.port || repo[2] !== target.manifestAsset ||
        (target.id === "zatca" && repo[1].toLowerCase() === "conifero2010-glitch/cashi-updates")) {
      throw new Error("Use the GitHub Releases URL for this Cashi edition");
    }
    return new URL(`/${repo[1]}/releases/download/v${manifest.version}/${manifest.file}`, source);
  }
  return new URL(manifest.file, source);
}

async function trustedFetch(url: URL, initial: URL, signal: AbortSignal, headers?: HeadersInit) {
  for (let count = 0; count < 6; count++) {
    if (url.origin !== initial.origin && !(initial.hostname === "github.com" && approvedRedirects.has(url.hostname) && !url.port)) {
      throw new Error("Unapproved update redirect");
    }
    const response = await fetch(url, { signal, headers, redirect: "manual" });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    const location = response.headers.get("location");
    await response.body?.cancel();
    if (!location) throw new Error("Missing release redirect destination");
    url = httpsUrl(new URL(location, url).href);
  }
  throw new Error("Too many release redirects");
}

async function boundedBody(response: Response, limit: number) {
  if (!response.ok || !response.body) { await response.body?.cancel(); throw new Error("Release download HTTP " + response.status); }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const data of response.body as any) {
    size += data.length;
    if (size > limit) throw new Error("Release response exceeds signed size");
    chunks.push(Buffer.from(data));
  }
  return Buffer.concat(chunks, size);
}

export function verifyPackage(file: string, manifest: ReleaseManifest) {
  const info = fs.lstatSync(file);
  if (!info.isFile() || info.nlink !== 1 || info.size !== manifest.size) throw new Error("Update package size or path changed");
  const hash = createHash("sha256");
  const block = Buffer.alloc(updateBlockSize);
  const fd = fs.openSync(file, "r");
  try {
    let size: number;
    while ((size = fs.readSync(fd, block)) > 0) hash.update(block.subarray(0, size));
  } finally { fs.closeSync(fd); }
  if (hash.digest("hex") !== manifest.sha256) throw new Error("Update package signature digest mismatch");
}

export function createUpdater(directory: string, source: string, publicKey: string, current: string, target: Edition = edition) {
  const configured = !!(source && publicKey);
  const origin = configured ? httpsUrl(source) : null;
  const key = configured ? signingKey(publicKey, "public") : null;
  let available: ReleaseManifest | null = null;
  let latest: ReleaseManifest | null = null;
  let lastCheck: string | null = null;
  let staged: string | null = null;
  let busy = false;
  let progress = 0;
  let failure = "";
  const historyPath = path.join(directory, "update-history.json");
  const history = () => {
    try { return JSON.parse(fs.readFileSync(historyPath, "utf8")) as { version: string; time: string; state: string }[]; }
    catch { return []; }
  };
  const status = () => ({ configured, current, latest: latest?.version ?? null, hasUpdate: !!available,
    lastCheck, notes: latest?.notes ?? "",
    staged: !!staged, busy, progress, failure, history: history() });

  async function check() {
    if (!origin || !key || busy) throw new Error("Update trust is unavailable or another operation is running");
    busy = true;
    failure = "";
    try {
      const response = await trustedFetch(origin, origin, AbortSignal.timeout(20000));
      const token = (await boundedBody(response, 200100)).toString("utf8");
      const next = validateManifest(readDocument("update", token, key), target);
      assetFor(origin, next, target);
      latest = next;
      if (staged && next.sha256 !== available?.sha256) staged = null;
      available = isNewer(current, next.version) ? next : null;
    } catch (error) { failure = (error as Error).message; throw error; }
    finally { busy = false; lastCheck = new Date().toISOString(); }
    return status();
  }

  async function download() {
    if (!origin || !available || busy) throw new Error("Check for a verified update first");
    const release = available;
    const asset = assetFor(origin, release, target);
    fs.mkdirSync(directory, { recursive: true });
    const destination = path.join(directory, release.file);
    const temp = destination + ".part";
    busy = true;
    staged = null;
    progress = 0;
    failure = "";
    try {
      if (fs.existsSync(destination)) {
        try { verifyPackage(destination, release); staged = destination; progress = 100; return status(); } catch { /* Re-download. */ }
      }
      fs.rmSync(temp, { force: true });
      const base = path.join(directory, `Cashi-Setup-${current}.exe`);
      let differential = false;
      if (release.blocks && fs.existsSync(base)) {
        try {
          const old = fs.openSync(base, "r");
          try {
            const out = fs.openSync(temp, "wx", 0o600);
            try {
              for (let i = 0; i < release.blocks.length; i++) {
                const offset = i * updateBlockSize;
                const length = Math.min(updateBlockSize, release.size - offset);
                let block = Buffer.alloc(length);
                if (fs.readSync(old, block, 0, length, offset) !== length || hashBuffer(block) !== release.blocks[i]) {
                  const response = await trustedFetch(asset, origin, AbortSignal.timeout(30000), { Range: `bytes=${offset}-${offset + length - 1}` });
                  if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${offset}-${offset + length - 1}/${release.size}`) {
                    await response.body?.cancel(); throw new Error("Range updates unavailable");
                  }
                  block = await boundedBody(response, length);
                  if (block.length !== length || hashBuffer(block) !== release.blocks[i]) throw new Error("Differential block verification failed");
                }
                fs.writeFileSync(out, block);
                progress = Math.min(99, Math.floor((offset + length) * 100 / release.size));
              }
              fs.fsyncSync(out);
            } finally { fs.closeSync(out); }
          } finally { fs.closeSync(old); }
          verifyPackage(temp, release);
          differential = true;
        } catch { fs.rmSync(temp, { force: true }); progress = 0; }
      }
      if (!differential) {
        const response = await trustedFetch(asset, origin, AbortSignal.timeout(25 * 60 * 1000));
        if (response.status !== 200 || !response.body) { await response.body?.cancel(); throw new Error("Update download HTTP " + response.status); }
        const fd = fs.openSync(temp, "wx", 0o600);
        try {
          let offset = 0;
          for await (const chunk of response.body as any) {
            offset += chunk.length;
            if (offset > release.size) throw new Error("Update exceeds signed size");
            fs.writeFileSync(fd, chunk);
            progress = Math.min(99, Math.floor(offset * 100 / release.size));
          }
          fs.fsyncSync(fd);
        } finally { fs.closeSync(fd); }
      }
      verifyPackage(temp, release);
      fs.renameSync(temp, destination);
      staged = destination;
      progress = 100;
    } catch (error) { failure = (error as Error).message; throw error; }
    finally { fs.rmSync(temp, { force: true }); busy = false; }
    return status();
  }

  return { status, check, download, prepare() {
    if (!staged || !available || busy || !isNewer(current, available.version)) throw new Error("No verified update staged");
    verifyPackage(staged, available);
    return { file: staged, manifest: available };
  }, record(version: string, state: string) {
    const temp = historyPath + ".tmp";
    fs.writeFileSync(temp, JSON.stringify([{ version, state, time: new Date().toISOString() }, ...history()].slice(0, 30)), { mode: 0o600 });
    fs.renameSync(temp, historyPath);
  } };
}
export type Updater = ReturnType<typeof createUpdater>;
