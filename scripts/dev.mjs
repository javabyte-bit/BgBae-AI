#!/usr/bin/env node
/**
 * One-command local development.
 *
 * Runs the Vite frontend and the Express API together so sign-in works
 * locally. Vite proxies /api/auth, /api/processing and /api/health to the API
 * on http://localhost:4000 (see vite.config.ts), so BOTH processes must run.
 *
 * Usage: npm run dev (or npm run dev:all)
 *
 * Hosted builds use `npm run build`; local `npm run dev` starts both services
 * so auth requests are not sent through Vite's proxy without an API process.
 */
import { spawn } from "node:child_process";

const isWindows = process.platform === "win32";
// npm is a shell script on POSIX and npm.cmd on Windows; shell:true lets us
// call the same command on both.
const npm = isWindows ? "npm.cmd" : "npm";

const processes = [
  { name: "web", args: ["run", "dev:web"] },
  { name: "api", args: ["run", "dev:api"] },
];

let shuttingDown = false;

function shutdown(code) {
  if (shuttingDown) return;
  shuttingDown = true;
  for (const { child } of children) {
    if (child.exitCode === null && child.signalCode === null && child.pid) {
      if (isWindows) {
        spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { stdio: "ignore" });
      } else {
        child.kill("SIGTERM");
      }
    }
  }
  if (typeof code === "number") process.exitCode = code;
}

const children = processes.map(({ name, args }) => {
  const child = spawn(npm, args, {
    stdio: ["inherit", "pipe", "pipe"],
    shell: true,
    env: process.env,
  });

  const prefix = `[${name}]`;
  const forward = (stream, sink) => {
    stream.setEncoding("utf8");
    let buffer = "";
    stream.on("data", (chunk) => {
      buffer += chunk;
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) sink(`${prefix} ${line}`);
    });
  };
  forward(child.stdout, (line) => console.log(line));
  forward(child.stderr, (line) => console.error(line));

  child.on("exit", (code, signal) => {
    if (signal) return; // killed as part of a coordinated shutdown
    console.log(`${prefix} exited (code ${code ?? 0}); stopping the other process.`);
    shutdown(code ?? 0);
  });

  child.on("error", (error) => {
    console.error(`${prefix} failed to start:`, error.message);
    shutdown(1);
  });

  return { name, child };
});

process.on("SIGINT", () => shutdown(0));
process.on("SIGTERM", () => shutdown(0));

console.log("Starting Vite (web) and Express (api) together. Press Ctrl+C to stop.");
