import { editions } from "../editions.js";

export type Edition = typeof editions.standard;
declare const __CASHI_EDITION__: Edition;
export const edition = typeof __CASHI_EDITION__ === "undefined" ? editions.standard : __CASHI_EDITION__;

export function assertDatabaseEdition(database: { _cashiEdition?: unknown }, expected = edition.id) {
  if ((database._cashiEdition === undefined ? "standard" : database._cashiEdition) !== expected) {
    throw new Error("قاعدة البيانات أو النسخة الاحتياطية تخص إصدارًا مختلفًا من كاشي.");
  }
}

export function protectEditionState<T extends { encrypt(value: string): Buffer; decrypt(bytes: Buffer): string }>(
  storage: T, appId: string,
): T {
  if (appId === editions.standard.appId) return storage;
  const prefix = appId + "\0";
  return {
    ...storage,
    encrypt: (value: string) => storage.encrypt(prefix + value),
    decrypt: (bytes: Buffer) => {
      const value = storage.decrypt(bytes);
      if (!value.startsWith(prefix)) throw new Error("Activation belongs to a different Cashi edition");
      return value.slice(prefix.length);
    },
  };
}
