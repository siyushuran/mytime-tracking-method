import type { SyncResponse } from './types'

export class ApiError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', ...(init.headers || {}) },
    ...init
  })
  if (!res.ok) {
    let msg = `请求失败 (${res.status})`
    try {
      const j = await res.json()
      if (j?.error) msg = j.error
    } catch {
      /* ignore */
    }
    throw new ApiError(res.status, msg)
  }
  return res.json() as Promise<T>
}

export interface Me {
  id: number
  username: string
  rev: number
  authenticated?: boolean
}

export const api = {
  me: () => request<Me>('/api/auth/me'),
  login: (username: string, password: string) =>
    request<Me>('/api/auth/login', { method: 'POST', body: JSON.stringify({ username, password }) }),
  register: (username: string, password: string) =>
    request<Me>('/api/auth/register', { method: 'POST', body: JSON.stringify({ username, password }) }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST', body: '{}' }),
  changePassword: (oldPw: string, newPw: string) =>
    request<{ ok: boolean }>('/api/auth/password', {
      method: 'POST',
      body: JSON.stringify({ old: oldPw, new: newPw })
    }),
  sync: (since: number, changes: unknown[]) =>
    request<SyncResponse>('/api/sync', { method: 'POST', body: JSON.stringify({ since, changes }) }),
  importBackup: (payload: unknown) =>
    request<{ imported: number; skipped?: number; removed?: number; backup?: string }>('/api/import', {
      method: 'POST',
      body: JSON.stringify(payload)
    })
}

export function downloadFile(url: string): void {
  const a = document.createElement('a')
  a.href = url
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
}
