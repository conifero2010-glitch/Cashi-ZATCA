export const editions = {
  standard: {
    id: "standard", appId: "com.cashi.pos", productName: "كاشي", shortcutName: "كاشي",
    profile: "كاشي - نظام الكاشير المتكامل", port: 3847,
    manifestAsset: "cashi-update.signed", versionedInstaller: true,
    installer: "Cashi-Setup-${version}.exe",
  },
  zatca: {
    id: "zatca", appId: "com.cashi.pos.zatca", productName: "Cashi POS ZATCA", shortcutName: "Cashi POS ZATCA",
    profile: "Cashi POS ZATCA", port: 4847,
    manifestAsset: "cashi-zatca-update.signed", versionedInstaller: false,
    installer: "Cashi-ZATCA-Setup.exe",
  },
};

export function getBuildEdition(value = "standard") {
  if (value === "standard" || value === "zatca") return editions[value];
  throw new Error("CASHI_EDITION must be standard or zatca.");
}
