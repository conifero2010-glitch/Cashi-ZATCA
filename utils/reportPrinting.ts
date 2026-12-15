import type { PrinterTargets } from "./printerRouting";

export type ReportPrintStatus = "ready" | "isolated" | "inactive" | "unconfigured" | "unavailable";

export async function reportPrintStatus(isolated: boolean, active: boolean,
  config: PrinterTargets | null,
  getPrinters: () => Promise<{ name: string }[]>): Promise<ReportPrintStatus> {
  if (isolated) return "isolated";
  if (!active) return "inactive";
  if (config?.interface === "network" && config.mode !== "shared") return config.networkAddress?.trim() ? "ready" : "unconfigured";
  const name = config?.printerName;
  if (!name?.trim()) return "unconfigured";
  try { return (await getPrinters()).some(printer => printer.name === name) ? "ready" : "unavailable"; }
  catch { return "unavailable"; }
}

