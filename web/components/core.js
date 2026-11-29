// The data layer and routing every page shares: fetch helpers and the hash route.
import { h } from 'preact';
import htm from 'htm';
import { useCallback, useEffect, useState } from 'preact/hooks';
import { fmtUsd } from '../ui/common.js';
import { apiHeaders } from '../session.js';

export const html = htm.bind(h);

// Data

export async function api(path, opts = {}) {
  const res = await fetch(`/api/${path}`, {
    method: opts.method ?? 'GET',
    headers: apiHeaders(opts.body !== undefined),
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data?.error ?? `HTTP ${res.status}`), { status: res.status });
  return data;
}

export function useApi(path, { interval } = {}) {
  const [state, setState] = useState({ data: undefined, error: undefined });
  const load = useCallback(async () => {
    if (!path) return;
    try {
      setState({ data: await api(path), error: undefined });
    } catch (e) {
      setState(s => ({ data: s.data, error: e.message, code: e.status }));
    }
  }, [path]);
  useEffect(() => {
    load();
    if (!interval) return;
    const t = setInterval(load, interval);
    return () => clearInterval(t);
  }, [load, interval]);
  return { ...state, reload: load };
}

export function useRoute() {
  const [hash, setHash] = useState(location.hash || '#/');
  useEffect(() => {
    const on = () => setHash(location.hash || '#/');
    addEventListener('hashchange', on);
    return () => removeEventListener('hashchange', on);
  }, []);
  return hash.slice(1).split('?')[0].split('/').filter(Boolean);
}

/** The query part of the hash: #/task/new?asset=hero → { asset: 'hero' } */
export function hashQuery() {
  return Object.fromEntries(new URLSearchParams(location.hash.split('?')[1] ?? ''));
}

export const fmtTime = t => (t ? new Date(t).toLocaleString() : '');

// Shell

/** Other running Atelier web apps (one per project), with requests waiting in them */
export const fmtCost = c => (c ? `${Math.round(c.amount * 1000) / 1000} ${c.unit}${c.usd != null ? ` (${fmtUsd(c.usd)})` : ''}` : '');

/** Read a picked file as a data URL */
export const readDataUrl = file =>
  new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
