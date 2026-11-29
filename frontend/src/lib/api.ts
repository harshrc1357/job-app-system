export const API = 'http://127.0.0.1:8000/api';

// Backend origin (no path) — used to resolve relative file URLs returned by the API
// e.g. "/resumes-files/foo/bar.pdf" → "http://127.0.0.1:8000/resumes-files/foo/bar.pdf"
export const BACKEND_ORIGIN = new URL(API).origin;

export async function apiFetch(path: string, opts: RequestInit = {}) {
  const res = await fetch(API + path, {
    headers: { 'Content-Type': 'application/json', ...opts.headers },
    cache: 'no-store',
    ...opts,
  });
  if (!res.ok) throw new Error(`API error ${res.status}`);
  return res.json();
}
