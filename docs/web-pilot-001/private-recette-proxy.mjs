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
  [/(\/(?:join|by-code)\/|\b(?:join_code|invitation_code)=)[\w%-]+/gi, "$1[REDACTED]"],
  [/\bRUSH(?:-|%2D)[A-Z0-9]{4,}\b/gi, "[REDACTED]"],
  [/((?:authorization\s*:\s*)?bearer\s+)(?:"[^"]*"|'[^']*'|[^\s"',]+)/gi, "$1[REDACTED]"],
  [/(\baccess_token=)(?:"[^"]*"|'[^']*'|[^&\s"',]+)/gi, "$1[REDACTED]"],
  [/(\btoken(?:=|%3D))(?:"[^"]*"|'[^']*'|[^&\s"',\])]+)/gi, "$1[REDACTED]"],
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
  let addr = rawAddr.trim().toLowerCase();
  if (addr.startsWith("[") && addr.endsWith("]")) {
    addr = addr.slice(1, -1);
  }
  const zoneIdx = addr.indexOf("%");
  if (zoneIdx !== -1) {
    addr = addr.slice(0, zoneIdx);
  }
  if (addr.startsWith("::ffff:")) {
    addr = addr.slice(7);
  }
  if (addr === "::1") return true;

  if (net.isIPv4(addr)) {
    const parts = addr.split(".").map((p) => Number.parseInt(p, 10));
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

  if (net.isIPv6(addr)) {
    if (addr.startsWith("::")) return false;
    const firstHextet = addr.split(":")[0];
    if (!firstHextet || !/^[0-9a-f]{1,4}$/.test(firstHextet)) return false;
    const val = Number.parseInt(firstHextet, 16);
    // fc00::/7 Unique Local Addresses (includes Tailscale fd7a:115c:a1e0::/48)
    if (val >= 0xfc00 && val <= 0xfdff) return true;
    // fe80::/10 Link-local
    if (val >= 0xfe80 && val <= 0xfebf) return true;
    return false;
  }

  return false;
}

function extractIpFromHeaderToken(token) {
  if (!token || typeof token !== "string") return "";
  let clean = token.trim().replace(/^"|"$/g, "");
  if (clean.startsWith("[")) {
    const endBracket = clean.indexOf("]");
    if (endBracket !== -1) {
      return clean.slice(1, endBracket);
    }
  }
  const firstColon = clean.indexOf(":");
  if (firstColon !== -1 && clean.indexOf(":", firstColon + 1) === -1) {
    // IPv4:port
    return clean.slice(0, firstColon);
  }
  return clean;
}

/**
 * Enforces private/Tailnet-only access even behind `tailscale serve` (loopback TCP +
 * X-Forwarded-For), and explicitly denies Tailscale Funnel or any public IP hop.
 */
export function authorizeRecetteRequest(req) {
  const remoteAddr = req?.socket?.remoteAddress || "";
  if (!isPrivateClientIp(remoteAddr)) {
    return { allowed: false, reason: "non-private-remote", clientIp: remoteAddr };
  }

  const headers = req?.headers || {};
  const funnelHdr = headers["tailscale-funnel-request"];
  if (
    funnelHdr !== undefined &&
    String(Array.isArray(funnelHdr) ? funnelHdr[0] : funnelHdr).trim() !== ""
  ) {
    return { allowed: false, reason: "tailscale-funnel-forbidden", clientIp: remoteAddr };
  }

  const forwardedCandidates = [];
  const xff = headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim() !== "") {
    for (const part of xff.split(",")) {
      forwardedCandidates.push(extractIpFromHeaderToken(part));
    }
  } else if (Array.isArray(xff)) {
    for (const entry of xff) {
      for (const part of String(entry).split(",")) {
        forwardedCandidates.push(extractIpFromHeaderToken(part));
      }
    }
  }

  const xRealIp = headers["x-real-ip"];
  if (typeof xRealIp === "string" && xRealIp.trim() !== "") {
    forwardedCandidates.push(extractIpFromHeaderToken(xRealIp));
  }

  const forwarded = headers.forwarded;
  if (typeof forwarded === "string" && forwarded.trim() !== "") {
    const matches = forwarded.matchAll(/\bfor=([^;,\s]+)/gi);
    for (const match of matches) {
      forwardedCandidates.push(extractIpFromHeaderToken(match[1]));
    }
  }

  for (const candidate of forwardedCandidates) {
    if (!isPrivateClientIp(candidate)) {
      return {
        allowed: false,
        reason: "non-private-forwarded-ip",
        clientIp: candidate || remoteAddr,
      };
    }
  }

  return {
    allowed: true,
    reason: forwardedCandidates.length > 0 ? "private-forwarded" : "private-remote",
    clientIp: forwardedCandidates[0] || remoteAddr,
  };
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

export function resolveUpstream(reqUrl, apiUrl, webUrl, apiPrefix) {
  const normalizedPrefix =
    typeof apiPrefix === "string" ? apiPrefix.replace(/\/+$/, "") : "";
  if (
    normalizedPrefix &&
    (reqUrl === normalizedPrefix ||
      reqUrl.startsWith(`${normalizedPrefix}/`) ||
      reqUrl.startsWith(`${normalizedPrefix}?`))
  ) {
    const tail = reqUrl.slice(normalizedPrefix.length);
    const stripped = tail.startsWith("?")
      ? `/${tail}`
      : tail === ""
      ? "/"
      : tail.replace(/^\/+/, "/");
    return { target: apiUrl, path: stripped, kind: "api" };
  }
  if (
    API_PATH_PREFIXES.some(
      (prefix) =>
        reqUrl === prefix ||
        reqUrl.startsWith(`${prefix}/`) ||
        reqUrl.startsWith(`${prefix}?`) ||
        (prefix.endsWith("/") && reqUrl.startsWith(prefix))
    )
  ) {
    return { target: apiUrl, path: reqUrl, kind: "api" };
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
    const authz = authorizeRecetteRequest(req);
    const reqUrl = req.url || "/";
    if (!authz.allowed) {
      logger.log("WARN", `DENIED (${authz.reason}) client=${authz.clientIp} method=${req.method} url=${reqUrl}`);
      res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Forbidden: private recette proxy accepts private/tailnet clients only (Funnel disabled).");
      return;
    }

    const upstream = resolveUpstream(reqUrl, apiUrl, webUrl, opts.apiPrefix);
    const authSummary = req.headers.authorization
      ? ` auth="${req.headers.authorization}"`
      : "";
    logger.log(
      "INFO",
      `HTTP ${req.method} ${reqUrl} -> ${upstream.kind} upstream=${upstream.path} client=${authz.clientIp}${authSummary}`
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
    const authz = authorizeRecetteRequest(req);
    const reqUrl = req.url || "/";
    if (!authz.allowed) {
      logger.log("WARN", `DENIED WS (${authz.reason}) client=${authz.clientIp} url=${reqUrl}`);
      clientSocket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      clientSocket.destroy();
      return;
    }

    const upstream = resolveUpstream(reqUrl, apiUrl, webUrl, opts.apiPrefix);
    logger.log("INFO", `WS UPGRADE ${reqUrl} -> ${upstream.kind} upstream=${upstream.path} client=${authz.clientIp}`);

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
