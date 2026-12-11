#!/usr/bin/env node
/**
 * Private HTTPS/WSS reverse proxy for PubRush WEB-PILOT-001 physical recette.
 *
 * Security & privacy guarantees:
 * - Zero production impact: forwards only to local staging API + local Next.js standalone.
 * - Private network enforcement: accepts ONLY loopback (127.0.0.1/::1), Tailscale CGNAT
 *   (100.64.0.0/10), or RFC1918 LAN addresses by default (rejects public IPs with 403).
 * - Strict JWT redaction on ALL proxy access/upgrade/error logs: masks `token=...`,
 *   `token%3D...`, `access_token=...`, and `Authorization: Bearer ...` before logging.
 * - Supports both TLS mode (HTTPS/WSS with --cert/--key) and HTTP loopback mode behind
 *   `tailscale serve --https=443` (recommended for iPhone Safari & Android Chrome trusted TLS).
 */

import fs from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";

const REDACT_PATTERNS = [
  [/((?:authorization\s*:\s*)?bearer\s+)(?:"[^"]*"|'[^']*'|[^\s"',]+)/gi, "$1[REDACTED]"],
  [/(\baccess_token=)(?:"[^"]*"|'[^']*'|[^&\s"',]+)/gi, "$1[REDACTED]"],
  [/(\btoken(?:=|%3D))(?:"[^"]*"|'[^']*'|[^&\s"',\]]+)/gi, "$1[REDACTED]"],
  [/(\bcode=)(?:"[^"]*"|'[^']*'|[^&\s"',]+)/gi, "$1[REDACTED]"],
];

export function redactSensitiveText(input) {
  if (typeof input !== "string") return String(input ?? "");
  let out = input;
  for (const [pattern, replacement] of REDACT_PATTERNS) {
    out = out.replace(pattern, replacement);
  }
  return out;
}

export function isPrivateClientIp(rawAddr) {
  if (!rawAddr || typeof rawAddr !== "string") return false;
  const addr = rawAddr.startsWith("::ffff:") ? rawAddr.slice(7) : rawAddr;
  if (addr === "127.0.0.1" || addr === "::1") return true;
  if (addr.startsWith("fc") || addr.startsWith("fd") || addr.startsWith("fe80:")) return true;

  const parts = addr.split(".").map((p) => Number.parseInt(p, 10));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return false;
  }
  const [a, b] = parts;
  // 127.0.0.0/8 loopback
  if (a === 127) return true;
  // 10.0.0.0/8 RFC1918
  if (a === 10) return true;
  // 172.16.0.0/12 RFC1918
  if (a === 172 && b >= 16 && b <= 31) return true;
  // 192.168.0.0/16 RFC1918
  if (a === 192 && b === 168) return true;
  // 100.64.0.0/10 Tailscale private tailnet (RFC6598)
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function parseArgs(argv) {
  const opts = {
    listenHost: "127.0.0.1",
    listenPort: 18443,
    apiTarget: "http://127.0.0.1:18000",
    webTarget: "http://127.0.0.1:3001",
    apiPrefix: "/api-proxy",
    certPath: null,
    keyPath: null,
    logFile: null,
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = argv[i + 1];
    if (arg === "--host" && next) { opts.listenHost = next; i += 1; }
    else if (arg === "--port" && next) { opts.listenPort = Number(next); i += 1; }
    else if (arg === "--api-target" && next) { opts.apiTarget = next; i += 1; }
    else if (arg === "--web-target" && next) { opts.webTarget = next; i += 1; }
    else if (arg === "--api-prefix" && next) { opts.apiPrefix = next; i += 1; }
    else if (arg === "--cert" && next) { opts.certPath = next; i += 1; }
    else if (arg === "--key" && next) { opts.keyPath = next; i += 1; }
    else if (arg === "--log-file" && next) { opts.logFile = next; i += 1; }
  }
  return opts;
}

const API_PATH_PREFIXES = [
  "/ws/",
  "/barathons",
  "/auth",
  "/health",
  "/me",
  "/users",
  "/bars",
  "/photo-mystery",
  "/photos",
];

function resolveUpstream(reqUrl, apiUrl, webUrl, apiPrefix) {
  if (API_PATH_PREFIXES.some((prefix) => reqUrl === prefix || reqUrl.startsWith(`${prefix}/`) || reqUrl.startsWith(`${prefix}?`) || (prefix.endsWith("/") && reqUrl.startsWith(prefix)))) {
    return { target: apiUrl, path: reqUrl, kind: "api" };
  }
  if (apiPrefix && (reqUrl === apiPrefix || reqUrl.startsWith(`${apiPrefix}/`))) {
    const stripped = reqUrl.slice(apiPrefix.length) || "/";
    return { target: apiUrl, path: stripped, kind: "api" };
  }
  return { target: webUrl, path: reqUrl, kind: "web" };
}

function createLogger(logFile) {
  const stream = logFile ? fs.createWriteStream(logFile, { flags: "a" }) : null;
  return {
    log(level, msg) {
      const safeLine = `${new Date().toISOString()} [${level}] ${redactSensitiveText(msg)}\n`;
      if (stream) {
        stream.write(safeLine);
      }
      process.stdout.write(safeLine);
    },
    close() {
      stream?.end();
    },
  };
}

export function startPrivateRecetteProxy(opts) {
  const apiUrl = new URL(opts.apiTarget);
  const webUrl = new URL(opts.webTarget);
  const logger = createLogger(opts.logFile);

  const handleRequest = (req, res) => {
    const clientIp = req.socket?.remoteAddress || "";
    const reqUrl = req.url || "/";
    if (!isPrivateClientIp(clientIp)) {
      logger.log("WARN", `DENIED non-private client=${clientIp} method=${req.method} url=${reqUrl}`);
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden: private recette proxy accepts private/tailnet clients only.");
      return;
    }

    const upstream = resolveUpstream(reqUrl, apiUrl, webUrl, opts.apiPrefix);
    const authSummary = req.headers.authorization
      ? ` auth="${req.headers.authorization}"`
      : "";
    logger.log(
      "INFO",
      `HTTP ${req.method} ${reqUrl} -> ${upstream.kind} client=${clientIp}${authSummary}`
    );

    const headers = { ...req.headers, host: upstream.target.host };
    const proxyReq = http.request(
      {
        hostname: upstream.target.hostname,
        port: Number(upstream.target.port) || 80,
        method: req.method,
        path: upstream.path,
        headers,
      },
      (proxyRes) => {
        res.writeHead(proxyRes.statusCode || 502, proxyRes.headers);
        proxyRes.pipe(res);
      }
    );

    proxyReq.on("error", (err) => {
      logger.log("ERROR", `HTTP upstream error url=${reqUrl} err=${err.message}`);
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      }
      res.end("Bad Gateway");
    });

    req.pipe(proxyReq);
  };

  const server =
    opts.certPath && opts.keyPath
      ? https.createServer(
          {
            cert: fs.readFileSync(opts.certPath),
            key: fs.readFileSync(opts.keyPath),
          },
          handleRequest
        )
      : http.createServer(handleRequest);

  server.on("upgrade", (req, clientSocket, head) => {
    const clientIp = req.socket?.remoteAddress || "";
    const reqUrl = req.url || "/";
    if (!isPrivateClientIp(clientIp)) {
      logger.log("WARN", `DENIED WS non-private client=${clientIp} url=${reqUrl}`);
      clientSocket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      clientSocket.destroy();
      return;
    }

    const upstream = resolveUpstream(reqUrl, apiUrl, webUrl, opts.apiPrefix);
    logger.log("INFO", `WS UPGRADE ${reqUrl} -> ${upstream.kind} client=${clientIp}`);

    const upstreamSocket = net.connect(
      Number(upstream.target.port) || 80,
      upstream.target.hostname,
      () => {
        const rawHeaders = [];
        for (let i = 0; i < req.rawHeaders.length; i += 2) {
          const k = req.rawHeaders[i];
          const v = req.rawHeaders[i + 1];
          if (k.toLowerCase() === "host") {
            rawHeaders.push(`Host: ${upstream.target.host}`);
          } else {
            rawHeaders.push(`${k}: ${v}`);
          }
        }
        const handshake =
          `${req.method || "GET"} ${upstream.path} HTTP/${req.httpVersion}\r\n` +
          `${rawHeaders.join("\r\n")}\r\n\r\n`;
        upstreamSocket.write(handshake);
        if (head && head.length > 0) {
          upstreamSocket.write(head);
        }
        upstreamSocket.pipe(clientSocket);
        clientSocket.pipe(upstreamSocket);
      }
    );

    upstreamSocket.on("error", (err) => {
      logger.log("ERROR", `WS upstream error url=${reqUrl} err=${err.message}`);
      clientSocket.destroy();
    });
    clientSocket.on("error", () => {
      upstreamSocket.destroy();
    });
  });

  server.listen(opts.listenPort, opts.listenHost, () => {
    const scheme = opts.certPath && opts.keyPath ? "https" : "http";
    logger.log(
      "INFO",
      `Private recette proxy listening on ${scheme}://${opts.listenHost}:${opts.listenPort} (api=${opts.apiTarget}, web=${opts.webTarget})`
    );
  });

  return { server, logger };
}

const isMain =
  process.argv[1] && new URL(`file://${process.argv[1]}`).href === import.meta.url;
if (isMain) {
  const opts = parseArgs(process.argv);
  const { server, logger } = startPrivateRecetteProxy(opts);
  process.on("SIGINT", () => {
    server.close(() => {
      logger.close();
      process.exit(0);
    });
  });
  process.on("SIGTERM", () => {
    server.close(() => {
      logger.close();
      process.exit(0);
    });
  });
}
