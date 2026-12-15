import { getBuildEdition } from "./editions.js";

const edition = getBuildEdition(process.env.CASHI_EDITION);

/**
 * @type {import('electron-builder').Configuration}
 */
const config = {
  appId: edition.appId,
  productName: edition.productName,
  ...(edition.id === "zatca" ? { extraMetadata: { name: "cashi-zatca", productName: edition.profile } } : {}),
  copyright: "Copyright © 2026 Cashi POS",
  
  directories: {
    output: edition.id === "zatca" ? "release-zatca" : "release",
    buildResources: "assets"
  },

  files: [
    ...(edition.id === "zatca" ? [
      { from: "build-zatca/dist", to: "dist" },
      { from: "build-zatca/dist-electron", to: "dist-electron" },
      "!dist/**/*",
      "!dist-electron/**/*",
    ] : ["dist/**/*", "dist-electron/**/*"]),
    "!build-zatca/**/*",
    "public/**/*",
    "assets/**/*",
    "!src",
    "!electron",
    "!.env*"
  ],

  // تضمين ملفات إضافية خارج asar
  extraResources: [
    {
      from: "public/manager",
      to: "manager",
      filter: ["**/*"]
    }
  ],

  win: {
    target: [
      {
        target: "nsis",
        arch: ["x64"]
      }
    ],
    icon: "assets/cashi-pos.ico",
    artifactName: edition.installer
  },

  nsis: {
    installerIcon: "assets/cashi-pos.ico",
    uninstallerIcon: "assets/cashi-pos.ico",
    installerHeaderIcon: "assets/cashi-pos.ico",
    oneClick: false,
    deleteAppDataOnUninstall: false,
    allowToChangeInstallationDirectory: edition.id === "standard",
    createDesktopShortcut: true,
    createStartMenuShortcut: true,
    shortcutName: edition.shortcutName
  },

  // ضغط بصيغة asar
  asar: true,
  compression: "maximum"
};

export default config;
