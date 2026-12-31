import { encodeXGnarly, XGnarlyCounters } from './xgnarly/encode'
import * as https from 'https'
import * as http from 'http'
import * as url from 'url'

export interface SignedRequest {
  url: string
  headers: Record<string, string>
  cookies: Record<string, string>
}

export interface SignerConfig {
  sessionCookies?: Record<string, string>
  userAgent?: string
  deviceId?: string
}

export class Signer {
  private sessionCookies: Record<string, string> = {}
  private userAgent: string
  private csrfToken: string = ''
  private csrfSessionId: string = ''
  private counters: XGnarlyCounters = {
    totalXHRRequests: 0,
    totalFetchRequests: 0,
    interceptedXHRRequests: 0,
    interceptedFetchRequests: 0,
  }

  constructor(config: SignerConfig = {}) {
    this.sessionCookies = { ...config.sessionCookies }
    this.userAgent = config.userAgent || 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/149.0.0.0 Safari/537.36'
  }

  setSessionCookies(cookies: Record<string, string>): void {
    this.sessionCookies = { ...cookies }
  }

  getSessionCookies(): Record<string, string> {
    return { ...this.sessionCookies }
  }

  getCsrfToken(): string {
    return this.csrfToken
  }

  getCsrfSessionId(): string {
    return this.csrfSessionId
  }

  async refreshCsrfToken(apiUrl: string): Promise<void> {
    const parsed = new url.URL(apiUrl)
    const options: https.RequestOptions = {
      hostname: parsed.hostname,
      port: parsed.port || 443,
      path: parsed.pathname + parsed.search,
      method: 'HEAD',
      headers: {
        'User-Agent': this.userAgent,
        'x-secsdk-csrf-request': '1',
        'x-secsdk-csrf-version': '1.2.5',
        Cookie: this.formatCookies(),
      },
    }

    const { headers } = await new Promise<{ headers: http.IncomingHttpHeaders }>((resolve, reject) => {
      const req = https.request({ ...options, timeout: 15000 }, (res) => {
        resolve({ headers: res.headers })
        res.resume()
      })
      req.on('timeout', () => { req.destroy(new Error('CSRF refresh timed out')) })
      req.on('error', reject)
      req.end()
    })

    const wareToken = headers['x-ware-csrf-token']
    if (wareToken) {
      const parts = (Array.isArray(wareToken) ? wareToken[0] : wareToken).split(',')
      this.csrfToken = parts[1]?.trim() || parts[0]?.trim() || ''
    }

    const setCookies = headers['set-cookie']
    if (setCookies) {
      const arr = Array.isArray(setCookies) ? setCookies : [setCookies]
      for (const c of arr) {
        const m = c.match(/^([^=]+)=([^;]+)/)
        if (m) {
          const name = m[1].trim()
          const value = m[2].trim()
          if (name === 'csrf_session_id') {
            this.csrfSessionId = value
            this.sessionCookies[name] = value
          } else {
            this.sessionCookies[name] = value
          }
        }
      }
    }
  }

  signUrl(rawUrl: string, method: string = 'GET', body?: string): SignedRequest {
    const parsed = new url.URL(rawUrl)
    const cleanParams = new URLSearchParams(parsed.search)
    cleanParams.delete('msToken')
    cleanParams.delete('X-Gnarly')
    cleanParams.delete('X-Bogus')

    const msToken = this.sessionCookies['msToken'] || ''
    if (msToken) {
      cleanParams.set('msToken', msToken)
    }

    const baseQs = cleanParams.toString()

    // Generate X-Bogus
    let xBogusVal: string = ''
    try {
      const frontierSign = require('../../frontierSign')
      xBogusVal = frontierSign(baseQs)['X-Bogus']
    } catch {
      const xbogus = require('xbogus')
      const baseUrlForSign = `${parsed.protocol}//${parsed.host}${parsed.pathname}${baseQs ? '?' + baseQs : ''}`
      xBogusVal = xbogus(baseUrlForSign, this.userAgent)
    }
    cleanParams.set('X-Bogus', xBogusVal)

    // Generate X-Gnarly (matches TikTokClient.request: exclude X-Bogus)
    const paramsForGnarly = new URLSearchParams(cleanParams)
    paramsForGnarly.delete('X-Bogus')
    this.counters.totalFetchRequests!++
    const xGnarlyVal = encodeXGnarly(paramsForGnarly.toString(), body || '', this.userAgent, this.counters)
    this.counters.interceptedFetchRequests!++
    cleanParams.set('X-Gnarly', xGnarlyVal)

    const signedUrl = `${parsed.protocol}//${parsed.host}${parsed.pathname}?${cleanParams.toString()}`

    // Build headers
    const headers: Record<string, string> = {
      'User-Agent': this.userAgent,
      Accept: 'application/json, text/plain, */*',
      Referer: 'https://www.tiktok.com/',
      Origin: 'https://www.tiktok.com',
    }
    if (this.csrfToken) {
      headers['x-secsdk-csrf-token'] = this.csrfToken
      headers['tt-csrf-token'] = this.csrfToken
    }
    if (body && method !== 'GET') {
      const trimmed = body.trim()
      headers['Content-Type'] = trimmed.startsWith('{') || trimmed.startsWith('[')
        ? 'application/json'
        : 'application/x-www-form-urlencoded'
    }

    return {
      url: signedUrl,
      headers,
      cookies: { ...this.sessionCookies },
    }
  }

  private formatCookies(): string {
    return Object.entries(this.sessionCookies)
      .map(([k, v]) => `${k}=${v}`)
      .join('; ')
  }
}
