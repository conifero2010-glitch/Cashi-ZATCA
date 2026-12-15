const fs = require("node:fs");
const path = require("node:path");
const { createPublicKey } = require("node:crypto");
const esbuild = require("esbuild");
const root = path.resolve(__dirname, "..");
const { getBuildEdition } = require("../editions.js");
const edition = getBuildEdition(process.env.CASHI_EDITION);
const zatca = edition.id === "zatca";
const electronOutput = path.join(root, zatca ? "build-zatca" : "", "dist-electron");
const publicFile = zatca ? process.env.CASHI_ZATCA_PUBLIC_TRUST_FILE : process.env.CASHI_PUBLIC_TRUST_FILE;
const verifierFile = zatca ? process.env.CASHI_ZATCA_ACTIVATION_VERIFIERS_FILE : process.env.CASHI_ACTIVATION_VERIFIERS_FILE;
let verifiers = null;
if (verifierFile) {
  const input = JSON.parse(fs.readFileSync(verifierFile, "utf8"));
  if (input?.schema !== 1 || !input.trial || !input.lifetime || input.trial.salt === input.lifetime.salt) {
    throw new Error("Separate salted trial and lifetime password verifiers are required");
  }
  verifiers = { schema: 1 };
  for (const kind of ["trial", "lifetime"]) {
    const { salt, digest } = input[kind];
    if (typeof salt !== "string" || typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(salt) || !/^[0-9a-f]{64}$/.test(digest)) {
      throw new Error("Invalid activation password verifier");
    }
    verifiers[kind] = { salt, digest };
  }
}
const trust = { licensePublicKey: "", updatePublicKey: "", manifestUrl: "" };
if (publicFile) {
  const input = JSON.parse(fs.readFileSync(publicFile, "utf8"));
  for (const field of ["licensePublicKey", "updatePublicKey"]) {
    const key = input[field];
    if (typeof key !== "string" || !/^-----BEGIN PUBLIC KEY-----\r?\n[A-Za-z0-9+/=\r\n]+-----END PUBLIC KEY-----\s*$/.test(key) ||
        createPublicKey(key).asymmetricKeyType !== "ed25519") throw new Error("Expected a public Ed25519 key in " + field);
    trust[field] = createPublicKey(key).export({ type: "spki", format: "pem" }).toString();
  }
  if (trust.updatePublicKey === trust.licensePublicKey) throw new Error("Use separate license and update keys");
  if (typeof input.manifestUrl !== "string") throw new Error("Missing manifest URL");
  if (input.manifestUrl) {
    const url = new URL(input.manifestUrl);
    const route = /^\/([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)\/releases\/latest\/download\/([^/]+)$/.exec(url.pathname);
    if (url.origin !== "https://github.com" || url.username || url.password || url.search || url.hash ||
        !route || route[2] !== edition.manifestAsset ||
        (zatca && route[1].toLowerCase() === "conifero2010-glitch/cashi-updates")) {
      throw new Error("Expected public GitHub Releases manifest URL for this Cashi edition");
    }
  }
  if (zatca) {
    if (!process.env.CASHI_PUBLIC_TRUST_FILE) throw new Error("Supply the Standard public trust for an edition key comparison");
    if (input.product !== edition.appId) throw new Error("The ZATCA trust file must identify com.cashi.pos.zatca");
    const standard = JSON.parse(fs.readFileSync(process.env.CASHI_PUBLIC_TRUST_FILE, "utf8"));
    const standardKeys = [standard.updatePublicKey, standard.licensePublicKey].map(key =>
      createPublicKey(key).export({ type: "spki", format: "pem" }).toString());
    if ([trust.updatePublicKey, trust.licensePublicKey].some(key => standardKeys.includes(key))) {
      throw new Error("ZATCA cannot reuse Standard signing keys");
    }
  }
  trust.manifestUrl = input.manifestUrl;
}
const project = { name: "project-files", setup(build) {
  build.onResolve({ filter: /.*/ }, args => {
    if (args.kind !== "entry-point" && !args.path.startsWith(".")) return { path: args.path, external: true };
    const base = path.resolve(args.importer ? path.dirname(args.importer) : root, args.path);
    const relative = path.relative(root, base);
    if (relative.startsWith("..") || path.isAbsolute(relative)) throw new Error("Import outside project");
    for (const file of [base, base + ".ts", base.replace(/\.js$/, ".ts"), path.join(base, "index.ts")]) {
      if (fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return { path: file, namespace: "project" };
    }
    throw new Error("Unresolved project module " + args.path);
  });
  build.onLoad({ filter: /.*/, namespace: "project" }, args => ({ contents: fs.readFileSync(args.path, "utf8"), loader: "ts" }));
} };

async function main() {
  const options = { absWorkingDir: root, bundle: true, platform: "node", packages: "external", plugins: [project],
    tsconfigRaw: {}, define: { __CASHI_EDITION__: JSON.stringify(edition), __CASHI_RELEASE_TRUST__: JSON.stringify(trust), __CASHI_ACTIVATION_VERIFIERS__: JSON.stringify(verifiers) } };
  const jobs = {
    server: [{ entryPoints: ["server.ts"], format: "esm", outfile: path.join(electronOutput, "server.js") }],
    electron: [{ entryPoints: ["electron/main.ts", "electron/printer.ts"], format: "esm", outdir: electronOutput },
      { entryPoints: ["electron/preload.ts"], format: "cjs", outfile: path.join(electronOutput, "preload.js") }],
    owner: [{ entryPoints: ["owner-tools/main.ts"], format: "cjs", outfile: path.join(root, "owner-tools/dist/main.cjs") }],
    maintenance: [{ entryPoints: ["owner-maintenance/main.ts"], format: "cjs", outfile: path.join(root, "owner-maintenance/dist/main.cjs") }],
  };
  const job = process.argv[2];
  if (!jobs[job]) throw new Error("Choose server, electron, owner, or maintenance");
  if (publicFile && !verifiers && (job === "electron" || job === "server")) {
    throw new Error("Configure the two owner activation password verifiers before building a commercial release");
  }
  for (const build of jobs[job]) await esbuild.build({ ...options, ...build });
  console.log(job + " built" + (publicFile ? " with owner public trust" : " with commercial trust unconfigured"));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
