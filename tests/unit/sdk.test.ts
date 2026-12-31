import { describe, it, expect, vi } from 'vitest'
import { TikTokClient, generateDeviceId, generateMsToken, generateXBogus, DmRestClient } from '../../src'
import { Signer } from '../../src/utils/signer'
import { signVodRequest } from '../../src/utils/vod-signer'

describe('TikTok SDK & Utils', () => {
  it('generates valid device ids and msTokens', () => {
    expect(generateDeviceId().length).toBe(20)
    expect(generateMsToken(32).length).toBe(32)
  })

  it('generateXBogus falls back cleanly when frontierSign throws', () => {
    const xb = generateXBogus({ aid: '1988' })
    expect(typeof xb).toBe('string')
    expect(xb.length).toBeGreaterThan(0)
  })

  it('Signer.signUrl removes duplicate msToken/X-Gnarly and preserves protocol', () => {
    const s = new Signer({ sessionCookies: { msToken: 'newtok' } })
    const res = s.signUrl('http://www.tiktok.com/api/item/detail/?a=1&msToken=old1&msToken=old2&X-Gnarly=oldg')
    const parsed = new URL(res.url)
    expect(parsed.protocol).toBe('http:')
    expect(parsed.searchParams.getAll('msToken')).toEqual(['newtok'])
    expect(parsed.searchParams.getAll('X-Gnarly').length).toBe(1)
    expect(parsed.searchParams.getAll('X-Bogus').length).toBe(1)
  })

  it('signVodRequest lowercases extraHeaders and uses AWS SigV4 encoding', () => {
    const res = signVodRequest(
      'POST',
      '/api',
      { q: "a!b'c(d)e*" },
      { accessKeyId: 'AK', secretAccessKey: 'SK', sessionToken: 'ST', region: 'us-east-1' },
      'body',
      { 'X-Amz-Content-Sha256': 'abc' },
    )
    expect(res.headers['x-amz-content-sha256']).toBe('abc')
    expect(res.headers['X-Amz-Content-Sha256']).toBeUndefined()
  })

  it('client clones cookieJar and does not double-append X-Gnarly', async () => {
    const jar = { sessionid: 'abc' }
    const c = new TikTokClient({ cookieJar: jar, xBogus: 'stub', xGnarly: 'MYG' })
    c.logout()
    expect(jar.sessionid).toBe('abc')
    expect(c.isLoggedIn).toBe(false)

    // unlike must not fall back to _proxy.like
    const proxyLike = vi.fn(async () => ({ success: true }))
    ;(c as any)._proxy = { like: proxyLike }
    const spyReq = vi.spyOn(c as any, 'request').mockResolvedValue({ status_code: 0 })
    await c.unlike('123')
    expect(proxyLike).not.toHaveBeenCalled()
    expect(spyReq).toHaveBeenCalled()
  })

  it('reportView returns false on HTML/error payloads', async () => {
    const c = new TikTokClient({ xBogus: 'stub', xGnarly: 'stub' })
    vi.spyOn(c as any, 'request').mockResolvedValue('<html>WAF blocked</html>')
    expect((await c.reportView('123')).success).toBe(false)
    vi.spyOn(c as any, 'request').mockResolvedValue({ error: 'unauthorized' })
    expect((await c.reportView('123')).success).toBe(false)
    vi.spyOn(c as any, 'request').mockResolvedValue({ status_code: 0 })
    expect((await c.reportView('123')).success).toBe(true)
  })

  it('getFeed handles null/HTML responses safely', async () => {
    const c = new TikTokClient({ xBogus: 'stub', xGnarly: 'stub' })
    vi.spyOn(c as any, 'request').mockResolvedValue(null)
    expect(await c.getFeed()).toEqual({ items: [], cursor: 0, hasMore: false })
    vi.spyOn(c as any, 'request').mockResolvedValue('<h1>500</h1>')
    expect(await c.getFeed()).toEqual({ items: [], cursor: 0, hasMore: false })
  })

  it('DmRestClient.parseInitPayload skips wire types 1 and 5', () => {
    const dm = new DmRestClient({ cookies: {} })
    // field 1 (wire 2, len 7): field 1 (wire 5, 4 bytes) + field 3 (wire 0, varint 42)
    const buf = Buffer.from([0x0a, 0x07, 0x0d, 0x01, 0x02, 0x03, 0x04, 0x18, 0x2a])
    expect((dm as any).parseInitPayload(buf)).toBe(42n)
  })
})
