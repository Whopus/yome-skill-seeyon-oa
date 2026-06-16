// Headless Node backend for @yome/seeyon-oa.
//
// This is a configurable HTTP connector. Seeyon deployments vary by product
// version, integration gateway, and customer-specific form/workflow mapping,
// so endpoint paths and auth headers can be overridden through a profile JSON.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { homedir } from 'node:os';

export const SKILL_DOMAIN = 'seeyon-oa';
export const SKILL_VERSION = '0.1.0';
export const IMPLEMENTS_SIGNATURE = '>=1.0.0 <2.0.0';

const BACKEND_ID = 'node-seeyon-oa-http';
const STATE_ROOT = process.env.YOME_STATE_HOME || join(homedir(), '.yome', 'state');
const STATE_FILE = join(STATE_ROOT, '@yome', 'seeyon-oa', 'session.json');
const CONFIG_FILE = join(homedir(), '.yome', 'seeyon-oa', 'config.json');
const SUPPORTED_ACTIONS = [
  'probe',
  'config.show',
  'todo.list',
  'todo.get',
  'workflow.status',
  'workflow.start',
  'approve',
  'user.find',
  'attachment.download',
  'raw.request',
];

const DEFAULT_ENDPOINTS = {
  token: {
    method: 'POST',
    path: '/seeyon/rest/token/{username}/{password}',
  },
  probe: {
    method: 'GET',
    path: '/seeyon/rest/org/currentUser',
  },
  'todo.list': {
    method: 'GET',
    path: '/seeyon/rest/affair/pending',
    query: { limit: '{limit}', offset: '{offset}', keyword: '{keyword}' },
  },
  'todo.get': {
    method: 'GET',
    path: '/seeyon/rest/affair/{todoId}',
  },
  'workflow.status': {
    method: 'GET',
    path: '/seeyon/rest/workflow/{instanceId}',
  },
  'workflow.start': {
    method: 'POST',
    path: '/seeyon/rest/workflow/start',
  },
  approve: {
    method: 'POST',
    path: '/seeyon/rest/affair/{todoId}/approve',
  },
  'user.find': {
    method: 'GET',
    path: '/seeyon/rest/org/member',
    query: { keyword: '{keyword}', limit: '{limit}' },
  },
  'attachment.download': {
    method: 'GET',
    path: '/seeyon/rest/attachment/{fileId}',
    response: 'binary',
  },
};

export async function dispatch(req) {
  try {
    return await handle(req || {});
  } catch (error) {
    return fail(`seeyon-oa backend: ${error.message || String(error)}`);
  }
}

async function handle(req) {
  const action = String(req.action || '');
  const positionals = Array.isArray(req.positionals) ? req.positionals.map(String) : [];
  const flags = req.flags && typeof req.flags === 'object' ? req.flags : {};
  const cwd = req.workingDirectory || process.env.YOME_WORKING_DIRECTORY || process.cwd();
  const config = loadConfig(flags, cwd);

  if (action === 'config.show') return configShow(config);
  if (action === 'probe') return probe(config, flags);
  if (action === 'todo.list') return todoList(config, positionals, flags);
  if (action === 'todo.get') return todoGet(config, positionals, flags);
  if (action === 'workflow.status') return workflowStatus(config, positionals, flags);
  if (action === 'workflow.start') return workflowStart(config, positionals, flags, cwd);
  if (action === 'approve') return approve(config, positionals, flags);
  if (action === 'user.find') return userFind(config, positionals, flags);
  if (action === 'attachment.download') return attachmentDownload(config, positionals, flags, cwd);
  if (action === 'raw.request') return rawRequest(config, positionals, flags, cwd);
  if (action === 'version') {
    return ok(JSON.stringify({ backend: BACKEND_ID, version: SKILL_VERSION, node: process.version, supports: SUPPORTED_ACTIONS }, null, 2));
  }
  return fail(`seeyon-oa ${action}: not supported. Supported: ${SUPPORTED_ACTIONS.join(', ')}`, 127);
}

function configShow(config) {
  return ok(JSON.stringify(sanitizeConfig(config), null, 2));
}

async function probe(config, flags) {
  assertBaseUrl(config);
  const endpoint = endpointFor(config, 'probe');
  if (truthy(flags.dryRun)) return ok(JSON.stringify(buildPreview(config, endpoint, {}, null), null, 2));
  const response = await requestEndpoint(config, endpoint, {}, null);
  return okJson({
    ok: true,
    backend: BACKEND_ID,
    baseUrl: config.baseUrl,
    status: response.status,
    data: response.data,
  });
}

async function todoList(config, positionals, flags) {
  assertBaseUrl(config);
  const endpoint = endpointFor(config, 'todo.list');
  const vars = {
    keyword: first(positionals) || stringFlag(flags.keyword),
    limit: stringFlag(flags.limit) || '20',
    offset: stringFlag(flags.offset) || '0',
    page: stringFlag(flags.page),
    size: stringFlag(flags.size),
    state: stringFlag(flags.state),
  };
  const response = await requestEndpoint(config, endpoint, vars, null);
  return okJson(normalizeListResponse(response.data, 'todos'));
}

async function todoGet(config, positionals, flags) {
  assertBaseUrl(config);
  const todoId = required(first(positionals) || stringFlag(flags.todoId) || stringFlag(flags.id), 'todo.get: missing <todoId>');
  const response = await requestEndpoint(config, endpointFor(config, 'todo.get'), { todoId, id: todoId }, null);
  return okJson(response.data);
}

async function workflowStatus(config, positionals, flags) {
  assertBaseUrl(config);
  const instanceId = required(first(positionals) || stringFlag(flags.instanceId) || stringFlag(flags.id), 'workflow.status: missing <instanceId>');
  const response = await requestEndpoint(config, endpointFor(config, 'workflow.status'), { instanceId, id: instanceId }, null);
  return okJson(response.data);
}

async function workflowStart(config, positionals, flags, cwd) {
  assertBaseUrl(config);
  assertWriteAllowed(flags, 'workflow.start');
  const template = required(stringFlag(flags.template) || first(positionals), 'workflow.start: missing --template');
  const form = readForm(flags.form, cwd);
  const body = {
    template,
    templateCode: template,
    title: stringFlag(flags.title),
    subject: stringFlag(flags.subject) || stringFlag(flags.title),
    form,
  };
  const endpoint = endpointFor(config, 'workflow.start');
  if (truthy(flags.dryRun)) return ok(JSON.stringify(buildPreview(config, endpoint, { template }, body), null, 2));
  const response = await requestEndpoint(config, endpoint, { template }, compactObject(body));
  return okJson(response.data);
}

async function approve(config, positionals, flags) {
  assertBaseUrl(config);
  assertWriteAllowed(flags, 'approve');
  const todoId = required(first(positionals) || stringFlag(flags.todoId) || stringFlag(flags.id), 'approve: missing <todoId>');
  const action = required(stringFlag(flags.action), 'approve: missing --action=agree|reject|transfer|add-sign|withdraw');
  const comment = stringFlag(flags.comment) || stringFlag(flags.opinion) || '';
  const body = compactObject({
    todoId,
    id: todoId,
    action,
    operation: action,
    comment,
    opinion: comment,
    targetUserId: stringFlag(flags.targetUserId),
    targetMemberId: stringFlag(flags.targetMemberId),
    nextUserId: stringFlag(flags.nextUserId),
  });
  const endpoint = endpointFor(config, 'approve');
  if (truthy(flags.dryRun)) return ok(JSON.stringify(buildPreview(config, endpoint, { todoId, id: todoId }, body), null, 2));
  const response = await requestEndpoint(config, endpoint, { todoId, id: todoId }, body);
  return okJson(response.data);
}

async function userFind(config, positionals, flags) {
  assertBaseUrl(config);
  const keyword = required(first(positionals) || stringFlag(flags.keyword) || stringFlag(flags.q), 'user.find: missing <keyword>');
  const vars = { keyword, q: keyword, limit: stringFlag(flags.limit) || '20' };
  const response = await requestEndpoint(config, endpointFor(config, 'user.find'), vars, null);
  return okJson(normalizeListResponse(response.data, 'users'));
}

async function attachmentDownload(config, positionals, flags, cwd) {
  assertBaseUrl(config);
  const fileId = required(first(positionals) || stringFlag(flags.fileId) || stringFlag(flags.id), 'attachment.download: missing <fileId>');
  const rawPath = stringFlag(flags.path) || stringFlag(flags.output) || `${fileId}`;
  const dest = resolveUserPath(rawPath, cwd);
  if (existsSync(dest) && !truthy(flags.force)) {
    return fail(`attachment.download: ${dest} exists; pass --force=true to overwrite`);
  }
  const response = await requestEndpoint(config, endpointFor(config, 'attachment.download'), { fileId, id: fileId }, null, {
    binary: true,
  });
  ensureParent(dest);
  writeFileSync(dest, response.buffer);
  return okJson({
    ok: true,
    path: dest,
    bytes: response.buffer.length,
    contentType: response.headers.get('content-type') || '',
  });
}

async function rawRequest(config, positionals, flags, cwd) {
  assertBaseUrl(config);
  const method = (first(positionals) || stringFlag(flags.method) || 'GET').toUpperCase();
  const rawPath = positionals[1] || stringFlag(flags.path) || stringFlag(flags.url);
  const path = required(rawPath, 'raw.request: missing <path>');
  if (method !== 'GET') assertWriteAllowed(flags, 'raw.request');
  const body = flags.body === undefined ? null : readJsonish(String(flags.body), cwd);
  const endpoint = {
    method,
    path,
    query: flags.query ? parseJsonObject(String(flags.query), cwd) : undefined,
    headers: flags.headers ? parseJsonObject(String(flags.headers), cwd) : undefined,
  };
  if (truthy(flags.dryRun)) return ok(JSON.stringify(buildPreview(config, endpoint, {}, body), null, 2));
  const response = await requestEndpoint(config, endpoint, {}, body);
  return okJson({
    status: response.status,
    headers: headersObject(response.headers),
    data: response.data,
  });
}

async function requestEndpoint(config, endpoint, vars, body, options = {}) {
  const method = String(endpoint.method || 'GET').toUpperCase();
  const url = buildUrl(config, endpoint, vars);
  const headers = {
    Accept: 'application/json, text/plain, */*',
    ...(endpoint.headers || {}),
  };
  if (body !== null && body !== undefined && !hasHeader(headers, 'content-type')) {
    headers['Content-Type'] = 'application/json';
  }
  Object.assign(headers, await authHeaders(config));

  const init = {
    method,
    headers,
  };
  if (body !== null && body !== undefined && method !== 'GET' && method !== 'HEAD') {
    init.body = typeof body === 'string' ? body : JSON.stringify(body);
  }

  const res = await fetch(url, init);
  const contentType = res.headers.get('content-type') || '';
  const buffer = Buffer.from(await res.arrayBuffer());
  if (!res.ok) {
    const text = buffer.toString('utf8');
    throw new Error(`HTTP ${res.status} ${method} ${url}: ${text.slice(0, 1000)}`);
  }
  if (options.binary || endpoint.response === 'binary') {
    return { status: res.status, headers: res.headers, buffer, data: null };
  }
  const text = buffer.toString('utf8');
  let data = text;
  if (contentType.includes('json') || looksJson(text)) {
    data = text ? JSON.parse(text) : null;
  }
  return { status: res.status, headers: res.headers, data };
}

async function authHeaders(config) {
  const auth = config.auth || {};
  const mode = auth.mode || inferAuthMode(config);
  if (mode === 'none') return {};
  if (mode === 'basic') {
    const username = required(auth.username || config.username, 'seeyon-oa auth: missing username');
    const password = required(auth.password || config.password, 'seeyon-oa auth: missing password');
    return { Authorization: `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}` };
  }

  let token = auth.token || config.token || '';
  if (!token && mode === 'login') token = await loginForToken(config);
  if (!token) return {};

  const headers = {};
  const tokenHeader = auth.tokenHeader || config.tokenHeader || 'token';
  const tokenPrefix = auth.tokenPrefix ?? config.tokenPrefix ?? '';
  headers[tokenHeader] = `${tokenPrefix}${token}`;
  if (auth.authorization !== false && (auth.authorization || auth.authorizationScheme)) {
    headers.Authorization = `${auth.authorizationScheme || 'Bearer'} ${token}`;
  }
  return headers;
}

async function loginForToken(config) {
  const auth = config.auth || {};
  const username = required(auth.username || config.username, 'seeyon-oa login auth: missing username');
  const password = required(auth.password || config.password, 'seeyon-oa login auth: missing password');
  const state = loadState();
  const key = `${config.baseUrl}|${username}`;
  const cached = state.tokens?.[key];
  if (cached?.token && (!cached.expiresAt || cached.expiresAt > Date.now())) return cached.token;

  const tokenEndpoint = endpointFor(config, 'token');
  const response = await requestEndpoint(
    { ...config, auth: { mode: 'none' } },
    tokenEndpoint,
    { username, password },
    auth.tokenBody ? renderObject(auth.tokenBody, { username, password }) : null,
  );
  const jsonPath = auth.tokenJsonPath || config.tokenJsonPath || 'id';
  const token = getByPath(response.data, jsonPath) || response.data?.token || response.data?.data?.token;
  if (!token) throw new Error(`login token response did not contain token at "${jsonPath}"`);
  const ttlSeconds = Number(auth.tokenTtlSeconds || config.tokenTtlSeconds || 7200);
  state.tokens = state.tokens || {};
  state.tokens[key] = { token: String(token), expiresAt: Date.now() + ttlSeconds * 1000 };
  saveState(state);
  return String(token);
}

function loadConfig(flags, cwd) {
  const file = stringFlag(flags.config) || process.env.YOME_SEEYON_OA_CONFIG || (existsSync(CONFIG_FILE) ? CONFIG_FILE : '');
  let config = {};
  if (file) config = parseJsonObject(file, cwd);
  if (process.env.YOME_SEEYON_OA_PROFILE) {
    config = deepMerge(config, JSON.parse(process.env.YOME_SEEYON_OA_PROFILE));
  }

  config.baseUrl = stringFlag(flags.baseUrl) || process.env.YOME_SEEYON_OA_BASE_URL || config.baseUrl || '';
  config.username = stringFlag(flags.username) || process.env.YOME_SEEYON_OA_USERNAME || config.username || '';
  config.password = stringFlag(flags.password) || process.env.YOME_SEEYON_OA_PASSWORD || config.password || '';
  config.token = stringFlag(flags.token) || process.env.YOME_SEEYON_OA_TOKEN || config.token || '';
  config.apiPrefix = process.env.YOME_SEEYON_OA_API_PREFIX || config.apiPrefix || '';
  config.auth = config.auth || {};
  config.auth.mode = stringFlag(flags.authMode) || process.env.YOME_SEEYON_OA_AUTH_MODE || config.auth.mode || config.authMode || '';
  config.auth.tokenHeader = process.env.YOME_SEEYON_OA_TOKEN_HEADER || config.auth.tokenHeader || config.tokenHeader || 'token';
  config.auth.tokenPrefix = process.env.YOME_SEEYON_OA_TOKEN_PREFIX ?? config.auth.tokenPrefix ?? config.tokenPrefix ?? '';

  if (process.env.YOME_SEEYON_OA_ENDPOINTS) {
    config.endpoints = deepMerge(config.endpoints || {}, JSON.parse(process.env.YOME_SEEYON_OA_ENDPOINTS));
  }
  config.endpoints = deepMerge(DEFAULT_ENDPOINTS, config.endpoints || {});
  if (config.baseUrl) config.baseUrl = String(config.baseUrl).replace(/\/+$/, '');
  return config;
}

function endpointFor(config, action) {
  const endpoint = config.endpoints?.[action];
  if (!endpoint) throw new Error(`missing endpoint mapping for ${action}`);
  return endpoint;
}

function buildUrl(config, endpoint, vars) {
  const rawPath = renderTemplate(String(endpoint.path || ''), vars);
  const base = rawPath.startsWith('http://') || rawPath.startsWith('https://')
    ? rawPath
    : `${config.baseUrl}${joinUrl(config.apiPrefix || '', rawPath)}`;
  const url = new URL(base);
  const query = endpoint.query || {};
  for (const [key, valueTemplate] of Object.entries(query)) {
    const value = renderTemplate(String(valueTemplate), vars);
    if (value !== '' && value !== 'undefined' && value !== 'null') url.searchParams.set(key, value);
  }
  return url.toString();
}

function buildPreview(config, endpoint, vars, body) {
  return {
    method: String(endpoint.method || 'GET').toUpperCase(),
    url: buildUrl(config, endpoint, vars),
    headers: sanitizeHeaders({ ...(endpoint.headers || {}) }),
    body,
  };
}

function renderTemplate(template, vars) {
  return template.replace(/\{([A-Za-z0-9_.-]+)\}/g, (_, key) => encodeURIComponent(String(vars[key] ?? '')));
}

function renderObject(value, vars) {
  if (Array.isArray(value)) return value.map((item) => renderObject(item, vars));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, renderObject(v, vars)]));
  }
  if (typeof value === 'string') return renderTemplate(value, vars);
  return value;
}

function readForm(raw, cwd) {
  if (raw === undefined || raw === null || raw === '') return {};
  return readJsonish(String(raw), cwd);
}

function readJsonish(raw, cwd) {
  if (raw.startsWith('@')) {
    const path = resolveUserPath(raw.slice(1), cwd);
    return JSON.parse(readFileSync(path, 'utf8'));
  }
  return JSON.parse(raw);
}

function parseJsonObject(rawOrPath, cwd) {
  const path = resolveUserPath(rawOrPath, cwd);
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
  const parsed = JSON.parse(rawOrPath);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('expected JSON object');
  }
  return parsed;
}

function normalizeListResponse(data, key) {
  if (Array.isArray(data)) return { [key]: data, total: data.length };
  if (!data || typeof data !== 'object') return { [key]: [], raw: data };
  const items = data.items || data.list || data.data || data.rows || data.result || [];
  if (Array.isArray(items)) {
    return {
      [key]: items,
      total: data.total ?? data.count ?? data.totalCount ?? items.length,
      raw: data,
    };
  }
  return data;
}

function inferAuthMode(config) {
  if (config.auth?.mode) return config.auth.mode;
  if (config.token || config.auth?.token) return 'token';
  if ((config.username || config.auth?.username) && (config.password || config.auth?.password)) return 'login';
  return 'none';
}

function assertBaseUrl(config) {
  if (!config.baseUrl) {
    throw new Error('missing baseUrl. Set YOME_SEEYON_OA_BASE_URL or provide --config=<profile.json>');
  }
}

function assertWriteAllowed(flags, action) {
  if (truthy(flags.dryRun)) return;
  if (truthy(flags.confirm)) return;
  if (String(process.env.YOME_SEEYON_OA_REQUIRE_CONFIRM || 'true').toLowerCase() === 'false') return;
  throw new Error(`${action}: mutating OA operation requires --confirm=true or --dry-run=true`);
}

function loadState() {
  try {
    return JSON.parse(readFileSync(STATE_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveState(state) {
  ensureParent(STATE_FILE);
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf8');
}

function resolveUserPath(raw, cwd) {
  if (!raw) return '';
  let value = String(raw);
  if (value === '~') value = homedir();
  else if (value.startsWith('~/')) value = join(homedir(), value.slice(2));
  return resolve(isAbsolute(value) ? value : join(cwd, value));
}

function ensureParent(file) {
  mkdirSync(dirname(file), { recursive: true });
}

function ok(stdout = '') {
  return { ok: true, stdout, stderr: '', exitCode: 0 };
}

function okJson(value) {
  return ok(JSON.stringify(value, null, 2));
}

function fail(stderr, exitCode = 1) {
  return { ok: false, stdout: '', stderr, exitCode };
}

function first(values) {
  return values.length ? String(values[0]) : '';
}

function stringFlag(value) {
  if (value === undefined || value === null || value === false) return '';
  return String(value);
}

function required(value, message) {
  if (value === undefined || value === null || value === '') throw new Error(message);
  return String(value);
}

function truthy(value) {
  if (typeof value === 'boolean') return value;
  if (value === undefined || value === null) return false;
  return !['', '0', 'false', 'no', 'off'].includes(String(value).trim().toLowerCase());
}

function compactObject(obj) {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined && v !== null && v !== ''));
}

function looksJson(text) {
  const t = text.trim();
  return (t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'));
}

function hasHeader(headers, name) {
  return Object.keys(headers).some((k) => k.toLowerCase() === name.toLowerCase());
}

function headersObject(headers) {
  return Object.fromEntries(headers.entries());
}

function sanitizeHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    out[key] = /authorization|token|secret|cookie/i.test(key) ? '<redacted>' : value;
  }
  return out;
}

function sanitizeConfig(config) {
  const clone = JSON.parse(JSON.stringify(config));
  for (const key of ['token', 'password', 'secret', 'appSecret']) {
    if (clone[key]) clone[key] = '<redacted>';
    if (clone.auth?.[key]) clone.auth[key] = '<redacted>';
  }
  return clone;
}

function getByPath(obj, path) {
  return String(path || '').split('.').filter(Boolean).reduce((cur, key) => cur?.[key], obj);
}

function joinUrl(prefix, path) {
  const a = String(prefix || '').replace(/\/+$/, '');
  const b = String(path || '').replace(/^\/+/, '');
  if (!a) return `/${b}`;
  if (!b) return a.startsWith('/') ? a : `/${a}`;
  return `${a.startsWith('/') ? a : `/${a}`}/${b}`;
}

function deepMerge(base, overlay) {
  const out = Array.isArray(base) ? [...base] : { ...(base || {}) };
  for (const [key, value] of Object.entries(overlay || {})) {
    if (value && typeof value === 'object' && !Array.isArray(value) && out[key] && typeof out[key] === 'object' && !Array.isArray(out[key])) {
      out[key] = deepMerge(out[key], value);
    } else {
      out[key] = value;
    }
  }
  return out;
}
