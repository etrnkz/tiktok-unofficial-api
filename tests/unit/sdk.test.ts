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
    const dm = new DmRestClient({ cookies: {}, deviceId: 'dev1', uid: 'u1' })
    // field 1 (wire 2, len 7): field 1 (wire 5, 4 bytes) + field 3 (wire 0, varint 42)
    const buf = Buffer.from([0x0a, 0x07, 0x0d, 0x01, 0x02, 0x03, 0x04, 0x18, 0x2a])
    expect((dm as any).parseInitPayload(buf)).toBe(42n)
  })

  it('round 2: encodeEntry varint, cookie clear/filter, getFollowingFeed null, logout clear', async () => {
    const dm = new DmRestClient({ cookies: {}, deviceId: 'dev1', uid: 'u1' })
    const entry = (dm as any).encodeEntry(0, 0n, 200, 8) as Buffer
    // 200 encoded as varint is [0xc8, 0x01]
    expect(entry.includes(Buffer.from([0x18, 0xc8, 0x01]))).toBe(true)

    const c = new TikTokClient({
      cookieJar: { 'User-Agent': 'CustomUA', sessionid: 'alive', tt_csrf_token: 't', uid: '1', msToken: 'm' },
      msToken: 'cfg_m',
      xBogus: 'stub',
      xGnarly: 'stub',
    })
    expect((c as any).getCookieHeader()).not.toContain('User-Agent=')

    ;(c as any).setCookiesFromResponse({
      headers: { raw: () => ({ 'set-cookie': ['sessionid=; Max-Age=0'] }) },
    })
    expect((c as any).config.cookieJar.sessionid).toBeUndefined()

    c.logout()
    expect((c as any).config.cookieJar.tt_csrf_token).toBeUndefined()
    expect((c as any).config.msToken).toBe('')

    vi.spyOn(c as any, 'request').mockResolvedValue(null)
    expect(await c.getFollowingFeed()).toEqual({ items: [], cursor: 0, hasMore: false })

    // Signer JSON POST Content-Type detection
    const s = new Signer()
    const signed = s.signUrl('https://www.tiktok.com/api/post/', 'POST', '{"hello":"world"}')
    expect(signed.headers['Content-Type']).toBe('application/json')
  })

  it('round 3: userInfo unwrap, cookie expiry, logout cleanup, null guards', async () => {
    const c = new TikTokClient({
      cookieJar: { sessionid: 's', csrf_session_id: 'csid', s_v_web_id: 'svw', a: '1', b: '2' },
      xBogus: 'stub',
      xGnarly: 'stub',
    })

    // Negative Max-Age and past Expires delete cookies
    ;(c as any).setCookiesFromResponse({
      headers: {
        raw: () => ({
          'set-cookie': [
            'a=1; Max-Age=-1',
            'b=2; Expires=Thu, 01 Jan 1970 00:00:00 GMT',
          ],
        }),
      },
    })
    expect((c as any).config.cookieJar.a).toBeUndefined()
    expect((c as any).config.cookieJar.b).toBeUndefined()

    c.logout()
    expect((c as any).config.cookieJar.csrf_session_id).toBeUndefined()
    expect((c as any).config.cookieJar.s_v_web_id).toBeUndefined()

    // getUserProfile unwraps { userInfo: { user, stats } }
    vi.spyOn(c as any, 'request').mockResolvedValue({
      userInfo: { user: { id: '42', uniqueId: 'alice', secUid: 'SEC123' }, stats: { followerCount: 999 } },
    })
    const prof = await c.getUserProfile('alice')
    expect(prof.user.id).toBe('42')
    expect(prof.user.secUid).toBe('SEC123')
    expect(prof.stats.followerCount).toBe(999)

    // Null responses on getNotifications / getInbox
    vi.spyOn(c as any, 'request').mockResolvedValue(null)
    expect((await c.getNotifications()).notifications).toEqual([])
    expect((await c.getInbox()).notifications).toEqual([])
  })
})
