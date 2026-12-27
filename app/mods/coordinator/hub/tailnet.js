// The hub's name and certificate, from Tailscale: the hub's API is served only over HTTPS, at the name Tailscale
// gives this machine (its MagicDNS name), with the certificate `tailscale cert` gets for it from Let's Encrypt,
// which browsers, Node and the mod trust as they are. Without Tailscale running, or with its HTTPS certificates off,
// there is no API, and each refusal says which. Run by Node on the hub, never loaded by the mod.

import { execFile, execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { HUB } from "../worker/folders.js";
import { Refusal } from "../worker/refusal.js";

// Where Tailscale's command is: on PATH, else where its installers put it (a server's PATH may lack them).
const BINARIES = ["tailscale", "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale", "/Applications/Tailscale.app/Contents/MacOS/Tailscale"];
const TLS = () => join(HUB(), "tls");
export const CERT = () => join(TLS(), "hub.crt");
export const KEY = () => join(TLS(), "hub.key");

// Tailscale's status from `bin`, or undefined when there's no such command; stopped, it still says so, exiting
// non-zero.
function status(bin) {
  let out;
  try {
    out = execFileSync(bin, ["status", "--json"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 15000 });
  } catch (e) {
    if (e.code === "ENOENT") return undefined;
    out = e.stdout;
  }
  try {
    return JSON.parse(out);
  } catch {
    throw new Refusal(`Tailscale's status on the hub can't be read (${bin}).`, 6);
  }
}

// This machine on the tailnet: { bin, name, ip } (its MagicDNS name and the IPv4 address that name resolves to),
// or a refusal saying what's missing.
export function tailnet() {
  for (const bin of BINARIES) {
    const s = status(bin);
    if (s === undefined) continue;
    if (s?.BackendState !== "Running") throw new Refusal(`Tailscale isn't running on the hub (${s?.BackendState ?? "no state"}): the hub serves only at its Tailscale name. Start Tailscale there.`, 6);
    const name = String(s.Self?.DNSName ?? "").replace(/\.$/, "");
    const ip = (s.Self?.TailscaleIPs ?? []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a));
    if (!name || !ip) throw new Refusal("Tailscale gives the hub no name and address: turn on MagicDNS in the tailnet's DNS settings.", 6);
    if (!(s.CertDomains ?? []).includes(name)) throw new Refusal(`Tailscale can't get ${name} a certificate: turn on HTTPS certificates in the tailnet's DNS settings.`, 6);
    return { bin, name, ip };
  }
  throw new Refusal("Tailscale isn't installed on the hub: the hub serves only at its Tailscale name, over HTTPS.", 6);
}

// The certificate for `t`'s name kept current in hub/tls (its key 600): `tailscale cert` gets one the first time
// (Let's Encrypt can take half a minute) and a new one only near expiry. Never waited on synchronously.
export function certify(t) {
  mkdirSync(TLS(), { recursive: true, mode: 0o700 });
  return new Promise((done, fail) =>
    execFile(t.bin, ["cert", "--cert-file", CERT(), "--key-file", KEY(), t.name], { timeout: 180_000 }, (e, _out, err) => {
      if (e) return fail(new Refusal(`Tailscale couldn't get ${t.name} a certificate: ${String(err || e.message).trim()}`, 6));
      chmodSync(KEY(), 0o600);
      done();
    }));
}

// The certificate and key as a TLS server takes them.
export const credentials = () => ({ cert: readFileSync(CERT()), key: readFileSync(KEY()) });
