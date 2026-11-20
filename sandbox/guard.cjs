'use strict';

/**
 * Best-effort network guard for the local process sandbox.
 *
 * The generated server is started with Node's permission model, a clean
 * environment, restricted filesystem reads and resource limits. Node's
 * permission model does not restrict sockets, so this preload blocks outbound
 * connections while still allowing the server itself to listen.
 *
 * This is defence in depth for local development. It is not a replacement for
 * the Docker runner, which is used automatically when Docker is available.
 */

const net = require('node:net');
const dns = require('node:dns');
const tls = require('node:tls');
const dgram = require('node:dgram');

function isLoopback(host) {
  if (!host) return true;
  const normalized = String(host).toLowerCase().replace(/^\[|\]$/g, '');
  return (
    normalized === 'localhost' ||
    normalized === '::1' ||
    normalized === '0.0.0.0' ||
    normalized === '::' ||
    normalized.startsWith('127.')
  );
}

function blocked(target) {
  const error = new Error(`NETWORK_BLOCKED: sandbox may not connect to ${target}`);
  error.code = 'NETWORK_BLOCKED';
  return error;
}

function hostFromArgs(args) {
  const first = args[0];
  if (first && typeof first === 'object') return first.host || first.hostname || null;
  if (typeof args[1] === 'string') return args[1];
  return null;
}

const originalConnect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function guardedConnect(...args) {
  const host = hostFromArgs(args);
  if (host && !isLoopback(host)) throw blocked(host);
  return originalConnect.apply(this, args);
};

const originalTlsConnect = tls.connect;
tls.connect = function guardedTlsConnect(...args) {
  const host = hostFromArgs(args);
  if (host && !isLoopback(host)) throw blocked(host);
  return originalTlsConnect.apply(this, args);
};

const originalLookup = dns.lookup;
dns.lookup = function guardedLookup(hostname, ...rest) {
  if (!isLoopback(hostname)) {
    const callback = rest.find((value) => typeof value === 'function');
    if (typeof callback === 'function') {
      process.nextTick(() => callback(blocked(hostname)));
      return {};
    }
    throw blocked(hostname);
  }
  return originalLookup.call(dns, hostname, ...rest);
};

const originalDgramSend = dgram.Socket.prototype.send;
dgram.Socket.prototype.send = function guardedDgramSend(...args) {
  const target = args[4] || args[3];
  if (typeof target === 'string' && !isLoopback(target)) throw blocked(target);
  return originalDgramSend.apply(this, args);
};

globalThis.fetch = function blockedFetch() {
  return Promise.reject(blocked('fetch'));
};
