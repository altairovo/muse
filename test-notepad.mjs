// Adapted from OpenSkydive test/e2e-win.js for GitHub-hosted Windows runners,
// which do not include the Microsoft.WindowsCalculator Appx package.
// This script is copied into the OpenSkydive checkout by the workflow, so its
// imports resolve against that checkout's node_modules and src/.
import { spawn, execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { enterLiveQueue } from "./src/live-queue.js";
import { NativeClient } from "./src/executor/native/client.js";

const root = dirname(fileURLToPath(import.meta.url));
const port = 18795;
const pipe = `\\\\.\\pipe\\openskydive-native-e2e-${process.pid}`;
const app = "notepad";
const marker = "OpenSkydive Windows test 42";
const results = [];
const note = (status, label, detail = "") => { results.push(status); console.log(`${status} ${label}${detail ? `: ${detail}` : ""}`); };
const sleep = (ms) => new Promise((ok) => setTimeout(ok, ms));

const PS = `Add-Type -Namespace W -Name U -MemberDefinition '[DllImport("user32.dll")] public static extern System.IntPtr GetForegroundWindow(); [DllImport("user32.dll")] public static extern bool GetCursorPos(out System.Drawing.Point p);' -ReferencedAssemblies System.Drawing
$p = New-Object System.Drawing.Point; [void][W.U]::GetCursorPos([ref]$p)
"$([W.U]::GetForegroundWindow()) $($p.X) $($p.Y)"`;
const desk = () => execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", PS], { windowsHide: true }).toString().trim();
const pidsOf = (image) => {
  try { return execFileSync("tasklist", ["/fi", `imagename eq ${image}`, "/fo", "csv", "/nh"], { windowsHide: true }).toString().split(/\r?\n/).map((l) => Number(l.split('","')[1])).filter(Boolean); } catch { return []; }
};
const notepadPids = () => pidsOf("notepad.exe");
const helperPids = () => pidsOf("openskydive-native.exe");

if (process.platform !== "win32") { console.log("test-notepad: Windows only"); process.exit(0); }
await enterLiveQueue("test-notepad.mjs");
const notepadBefore = new Set(notepadPids());
const helpersBefore = new Set(helperPids());
const env = { ...process.env, OPENSKYDIVE_EXECUTOR: "native", OPENSKYDIVE_NATIVE_SOCKET: pipe };
const service = spawn(process.execPath, [join(root, "bin", "openskydive.js"), "serve", "--port", String(port)], { env, windowsHide: true, stdio: ["ignore", "inherit", "inherit"] });
let helperPid = null;
let cleaned = false;
const cleanup = () => {
  if (cleaned) return;
  cleaned = true;
  try { service.kill(); } catch { /* gone */ }
  const helpers = new Set([helperPid, ...helperPids().filter((p) => !helpersBefore.has(p))].filter(Boolean));
  for (const pid of helpers) try { process.kill(pid); } catch { /* gone */ }
  for (const pid of notepadPids()) if (!notepadBefore.has(pid)) try { process.kill(pid); } catch { /* gone */ }
};
process.prependListener("exit", cleanup);
for (const sig of ["SIGINT", "SIGTERM", "SIGBREAK", "SIGHUP"]) process.on(sig, () => { console.log(`test-notepad: ${sig}, stopping`); process.exit(130); });
process.on("uncaughtException", (e) => { console.log(`FAIL test-notepad: ${e.stack ?? e}`); process.exit(1); });
process.on("unhandledRejection", (e) => { console.log(`FAIL test-notepad: ${e?.stack ?? e}`); process.exit(1); });

const textOf = (res) => res.content.find((c) => c.type === "text")?.text ?? "";
const parse = (res) => { try { return JSON.parse(textOf(res)); } catch { return null; } };

let failed = false;
try {
  let health = null;
  for (let t = 0; t < 60 && !health; t++) {
    await sleep(250);
    health = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.json()).catch(() => null);
  }
  note(health ? "PASS" : "FAIL", "/health answers", health ? `version ${health.version}, ax_trusted ${health.ax_trusted}` : "no answer in 15 s");
  if (!health) throw new Error("service did not start");

  const client = new Client({ name: "openskydive-notepad-e2e", version: "0" }, { capabilities: {} });
  await client.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  const before = desk();
  const tools = (await client.listTools()).tools.map((t) => t.name);
  note(tools.includes("observe") && tools.includes("act") ? "PASS" : "FAIL", "tools", tools.join(","));

  const t0 = Date.now();
  const obs = await client.callTool({ name: "observe", arguments: { app, screenshot: true } }, undefined, { timeout: 60000 });
  const text = textOf(obs);
  const hasShot = obs.content.some((c) => c.type === "image");
  console.log(text.split("\n").slice(0, 60).join("\n"));
  note(!obs.isError && text.length > 0 ? "PASS" : "FAIL", "observe Notepad", obs.isError ? text.slice(0, 300) : `${text.split("\n").length} lines, screenshot ${hasShot ? "yes" : "no"}, ${Date.now() - t0} ms`);
  if (obs.isError) throw new Error("observe Notepad failed");

  // Click the document/edit element when the tree names one, then type the marker.
  const docLine = text.split("\n").find((l) => /^\s*\d+ .*\b(document|edit|text area|rich edit)\b/i.test(l));
  const docIndex = docLine ? Number(/^\s*(\d+)/.exec(docLine)[1]) : null;
  const steps = [];
  if (Number.isInteger(docIndex)) steps.push({ click: docIndex });
  steps.push({ type: marker });
  const t1 = Date.now();
  const r = await client.callTool({ name: "act", arguments: { app, steps, until: { ax_contains: marker }, timeout_ms: 10000 } }, undefined, { timeout: 60000 });
  const res = parse(r);
  const why = res ? (res.events ?? []).map((e) => e.note).filter(Boolean).join(" | ") || res.failed?.error || "" : textOf(r);
  note(res?.ok ? "PASS" : "FAIL", "act type marker into Notepad", res?.ok ? `${Date.now() - t1} ms${why ? `; ${why.slice(0, 300)}` : ""}` : why.slice(0, 400));

  const obs2 = await client.callTool({ name: "observe", arguments: { app } }, undefined, { timeout: 60000 });
  note(textOf(obs2).includes(marker) ? "PASS" : "FAIL", "observe reads marker back");

  // Clear the document so quitting does not raise a save dialog.
  const c = await client.callTool({ name: "act", arguments: { app, steps: [{ key: "ctrl+a" }, { key: "Delete" }] } }, undefined, { timeout: 60000 });
  const cleared = parse(c);
  note(cleared?.ok ? "PASS" : "FAIL", "act ctrl+a Delete clears Notepad", cleared?.ok ? "" : textOf(c).slice(0, 300));

  const after = desk();
  console.log(`INFO foreground window and cursor: ${before} -> ${after} (${after === before ? "unchanged" : "changed"})`);

  if (notepadBefore.size) note("PENDING", "quit Notepad", "it was running before the test: left open");
  else {
    const q = await client.callTool({ name: "act", arguments: { app, steps: [{ quit: true }] } }, undefined, { timeout: 60000 });
    const qr = parse(q);
    const said = JSON.stringify(qr ?? textOf(q));
    note(qr?.ok && /no longer running/.test(said) ? "PASS" : "FAIL", "act quit Notepad", said.slice(0, 300));
  }

  const h = new NativeClient({ path: pipe });
  const hh = await h.call("health", {}, { timeoutMs: 5000, launch: false }).catch(() => null);
  h.close();
  helperPid ??= hh?.pid ?? null;
  // GitHub-hosted Windows runners run as an elevated administrator, so the helper
  // reports high integrity there; a normal desktop user would report medium.
  note(hh?.interactive && ["medium", "high"].includes(hh?.integrity) ? "PASS" : "FAIL", "helper in the interactive session",
    hh ? `session ${hh.session}, integrity ${hh.integrity}` : "no health reply");
  await client.close();
} catch (e) {
  failed = true;
  console.log(`FAIL test-notepad: ${e.message}`);
}
const fails = results.filter((s) => s === "FAIL").length;
console.log(`test-notepad: ${results.filter((s) => s === "PASS").length} pass, ${fails} fail, ${results.filter((s) => s === "PENDING").length} pending`);
process.exit(failed || fails ? 1 : 0);
