import type { FeishuConnection } from '../shared/modelLibrary'

const origin = 'https://open.feishu.cn/open-apis'
export interface CloudFile { token: string; name: string; type: string; modified_time?: string | number }
interface Envelope { code?: number; msg?: string; tenant_access_token?: string; expire?: number; data?: unknown }

export function feishuFolder(value: string) {
  try {
    const url = new URL(value)
    if (url.protocol !== 'https:' || url.username || url.password || url.port || !(url.hostname === 'feishu.cn' || url.hostname.endsWith('.feishu.cn'))) throw new Error()
    const token = /^\/drive\/folder\/([A-Za-z0-9_-]+)\/?$/.exec(url.pathname)?.[1]
    if (!token) throw new Error()
    return token
  } catch { throw new Error('请输入飞书云盘的文件夹链接。') }
}
function apiError(code: number | undefined, status: number) {
  // Do not expose server bodies: they can contain request or credential details.
  return new Error(`飞书读取失败（${code ?? status}）。请检查应用凭证、已发布的读取/下载权限，以及目标文件夹是否已添加该应用。`)
}
export class FeishuClient {
  readonly folder: string
  private token = ''
  private expires = 0
  constructor(readonly connection: FeishuConnection, private request: typeof fetch = fetch) {
    if (!connection || typeof connection.appId !== 'string' || !/^cli_[A-Za-z0-9]+$/.test(connection.appId)
      || typeof connection.appSecret !== 'string' || connection.appSecret.length < 8 || connection.appSecret.length > 512) {
      throw new Error('请填写有效的 App ID 和 App Secret。')
    }
    this.folder = feishuFolder(connection.folderUrl)
  }
  private async accessToken(signal: AbortSignal) {
    if (this.token && Date.now() < this.expires) return this.token
    const response = await this.request(origin + '/auth/v3/tenant_access_token/internal', {
      method: 'POST', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: this.connection.appId, app_secret: this.connection.appSecret }),
    })
    const data = await response.json() as Envelope
    if (!response.ok || data.code !== 0 || typeof data.tenant_access_token !== 'string') throw apiError(data.code, response.status)
    this.token = data.tenant_access_token
    this.expires = Date.now() + Math.max(0, Math.min(Number(data.expire) || 0, 7200) - 60) * 1000
    return this.token
  }
  private async get(path: string, signal: AbortSignal, retry = true): Promise<Response> {
    const token = await this.accessToken(signal)
    const response = await this.request(origin + path, { redirect: 'error',
      headers: { Authorization: 'Bearer ' + token }, signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]) })
    if (response.headers.get('content-type')?.includes('json')) {
      const data = await response.clone().json() as Envelope
      if (retry && [99991661, 99991663, 99991668].includes(data.code ?? 0)) {
        await response.body?.cancel(); this.expires = 0; this.token = ''
        return this.get(path, signal, false)
      }
      if (data.code !== 0) { await response.body?.cancel(); throw apiError(data.code, response.status) }
    }
    if (!response.ok) { await response.body?.cancel(); throw apiError(undefined, response.status) }
    return response
  }
  async list(folder: string, page: string, signal: AbortSignal) {
    const params = new URLSearchParams({ folder_token: folder, page_size: '200' })
    if (page) params.set('page_token', page)
    const response = await this.get('/drive/v1/files?' + params, signal)
    const value = await response.json() as { data?: { files?: CloudFile[]; has_more?: boolean; next_page_token?: string } }
    if (!Array.isArray(value.data?.files)) throw new Error('飞书返回的目录清单格式不正确。')
    return value.data as { files: CloudFile[]; has_more?: boolean; next_page_token?: string }
  }
  async download(token: string, signal: AbortSignal) {
    if (!/^[A-Za-z0-9_-]+$/.test(token)) throw new Error('无效的模型文件标识。')
    const response = await this.get(`/drive/v1/files/${token}/download`, signal)
    if (!response.body || response.headers.get('content-type')?.includes('json')) throw new Error('飞书未返回可下载的模型内容。')
    return response
  }
}
