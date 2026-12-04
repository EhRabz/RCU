// Entry point: runs the server and reports any startup crash (the exe has no console window).
import { dirname, join } from "path";
import { appendFileSync } from "fs";
const DIR = /bun(\.exe)?$/i.test(process.execPath) ? process.cwd() : dirname(process.execPath);
let started = false;
setTimeout(() => (started = true), 8000);
function fatal(e: any) {
  const msg = String(e?.stack ?? e);
  try { appendFileSync(join(DIR, "CardUploader.log"), new Date().toISOString() + "\n" + msg + "\n\n"); } catch {}
  if (started) return; // after startup: log only, keep running
  if (process.platform === "win32")
    Bun.spawn(["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", "Add-Type -AssemblyName PresentationFramework; [void][System.Windows.MessageBox]::Show($env:CU_ERR,'CardUploader could not start')"],
      { windowsHide: true, env: { ...process.env, CU_ERR: msg.slice(0, 1500) + "\n\n(Also saved to CardUploader.log)" } });
  setTimeout(() => process.exit(1), 3000);
}
process.on("uncaughtException", fatal);
process.on("unhandledRejection", fatal);
try { await import("./server.ts"); } catch (e) { fatal(e); }
