import { YouTubeMusicService } from './YouTubeMusicService'

const CPN_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_'

function randomCpn(length = 16): string {
  let out = ''
  for (let i = 0; i < length; i++) {
    out += CPN_ALPHABET.charAt(Math.floor(Math.random() * CPN_ALPHABET.length))
  }
  return out
}

interface InnerTubeClient {
  name: string
  version: string
  itags: number[]
  /** visionOS/mobile-only context fields (1:1 NewPipeExtractor InnertubeClientRequestInfo) */
  clientScreen?: string
  platform?: string
  deviceMake?: string
  deviceModel?: string
  osName?: string
  osVersion?: string
  /** true = pakai youtubei.googleapis.com + X-Goog-Api-Format-Version: 2 (non-web client) */
  mobile?: boolean
}

export class StreamResolverService {
  private static cache = new Map<string, { url: string; timestamp: number }>()
  private static visitorData: string | null = null

  private static cleanQuery(str: string): string {
    return str
      .replace(/\(.*?\)/g, '')
      .replace(/\[.*?\]/g, '')
      .replace(/ft\..*/gi, '')
      .replace(/feat\..*/gi, '')
      .replace(/\s+/g, ' ')
      .trim()
  }

  /**
   * Cek apakah sebuah ID adalah format valid YouTube Video ID (11 karakter alphanumeric, '-' atau '_')
   */
  private static isYouTubeVideoId(id: string): boolean {
    return /^[a-zA-Z0-9_-]{11}$/.test(id)
  }

  /**
   * UA visionOS 1:1 NewPipeExtractor v0.27.2 (YoutubeParsingHelper.getVisionOsUserAgent)
   */
  private static visionOsUserAgent(): string {
    return 'com.google.visionos.youtube/1.04(RealityDevice17,1; U; CPU visionOS 26_6_0 like Mac OS X; US)'
  }

  /**
   * Ambil visitorData sekali per sesi (wajib untuk client non-web / visionOS).
   */
  private static async getVisitorData(): Promise<string | null> {
    if (this.visitorData) return this.visitorData
    try {
      const client: InnerTubeClient = {
        name: 'VISIONOS',
        version: '1.04',
        itags: [],
        clientScreen: 'WATCH',
        platform: 'MOBILE',
        deviceMake: 'Apple',
        deviceModel: 'RealityDevice17,1',
        osName: 'visionOS',
        osVersion: '26.6.0.23O770',
        mobile: true
      }
      const res = await fetch('https://youtubei.googleapis.com/youtubei/v1/visitor_id?prettyPrint=false', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': this.visionOsUserAgent(),
          'X-Goog-Api-Format-Version': '2'
        },
        body: JSON.stringify({
          context: { client: this.buildClientContext(client) },
          request: { internalExperimentFlags: [], useSsl: true },
          user: { lockedSafetyMode: false }
        })
      })
      if (!res.ok) return null
      const data = await res.json()
      const vd = data?.responseContext?.visitorData || null
      if (vd) this.visitorData = vd
      return vd
    } catch {
      return null
    }
  }

  private static buildClientContext(client: InnerTubeClient, visitorData?: string | null): Record<string, any> {
    return {
      clientName: client.name,
      clientVersion: client.version,
      ...(client.clientScreen ? { clientScreen: client.clientScreen } : {}),
      ...(client.platform ? { platform: client.platform } : {}),
      ...(client.deviceMake ? { deviceMake: client.deviceMake } : {}),
      ...(client.deviceModel ? { deviceModel: client.deviceModel } : {}),
      ...(client.osName ? { osName: client.osName } : {}),
      ...(client.osVersion ? { osVersion: client.osVersion } : {}),
      ...(visitorData ? { visitorData } : {}),
      hl: 'en',
      gl: 'US',
      utcOffsetMinutes: 0
    }
  }

  /**
   * Tembak direct stream URL.
   * Prioritas: VISIONOS (workaround SABR enforcement, 1:1 NewPipeExtractor 0.27.2) -> IOS -> ANDROID_VR -> ANDROID.
   * URL CDN yang ditolak 403 tanpa CPN + UA matching akan ditambahkan &cpn=<nonce>.
   */
  private static async fetchInnerTubeDirect(videoId: string): Promise<string | null> {
    const clients: InnerTubeClient[] = [
      {
        name: 'VISIONOS',
        version: '1.04',
        itags: [140, 251, 139],
        clientScreen: 'WATCH',
        platform: 'MOBILE',
        deviceMake: 'Apple',
        deviceModel: 'RealityDevice17,1',
        osName: 'visionOS',
        osVersion: '26.6.0.23O770',
        mobile: true
      },
      {
        name: 'IOS',
        version: '20.10.4',
        itags: [140, 251, 139],
        deviceModel: 'iPhone16,2',
        mobile: true
      },
      {
        name: 'ANDROID_VR',
        version: '1.60.19',
        itags: [140, 251, 139],
        mobile: true
      },
      {
        name: 'ANDROID',
        version: '21.03.36',
        itags: [140, 18, 251],
        mobile: true
      }
    ]

    const visitorData = await this.getVisitorData()

    for (const client of clients) {
      try {
        const cpn = randomCpn(16)
        const payload = {
          context: {
            client: this.buildClientContext(client, visitorData)
          },
          videoId,
          cpn,
          contentCheckOk: true,
          racyCheckOk: true
        }

        const isVisionOs = client.name === 'VISIONOS'
        const endpoint = client.mobile
          ? `https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false&t=${randomCpn(12)}&id=${videoId}`
          : `https://www.youtube.com/youtubei/v1/player?prettyPrint=false&id=${videoId}`

        const res = await fetch(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': isVisionOs ? this.visionOsUserAgent() : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
            ...(client.mobile ? { 'X-Goog-Api-Format-Version': '2' } : {})
          },
          body: JSON.stringify(payload)
        })

        if (!res.ok) continue
        const data = await res.json()
        const formats = [
          ...(data?.streamingData?.adaptiveFormats || []),
          ...(data?.streamingData?.formats || [])
        ]

        let chosenUrl: string | null = null
        for (const itag of client.itags) {
          const match = formats.find((f: any) => f.itag === itag && f.url)
          if (match?.url) {
            chosenUrl = match.url
            break
          }
        }
        if (!chosenUrl) {
          const anyUrl = formats.find((f: any) => f.url && (f.mimeType?.includes('audio') || f.mimeType?.includes('video/mp4')))
          if (anyUrl?.url) chosenUrl = anyUrl.url
        }
        if (!chosenUrl) continue

        // CPN wajib ikut di query URL: tanpa ini CDN balas 403 ("Playback ditolak sistem").
        if (!/[?&]cpn=/.test(chosenUrl)) {
          chosenUrl += (chosenUrl.includes('?') ? '&' : '?') + 'cpn=' + cpn
        }
        return chosenUrl
      } catch {
        // Coba client berikutnya
      }
    }

    return null
  }

  /**
   * Cocokkan lagu katalog non-YouTube / Deezer ke YouTube Video ID yang tepat
   */
  private static async matchTrackToYouTubeVideoId(
    title: string,
    artist: string,
    targetDuration?: number
  ): Promise<string | null> {
    const cleanTitle = this.cleanQuery(title)
    const cleanArtist = this.cleanQuery(artist)

    const queries = [
      `${cleanArtist} - ${cleanTitle} Topic`,
      `${cleanArtist} ${cleanTitle} Official Audio`,
      `${cleanArtist} ${cleanTitle} Audio`,
      `${cleanArtist} ${cleanTitle}`
    ]

    let bestMatchId: string | null = null
    let bestDiff = 999999

    for (const q of queries) {
      try {
        const results = await YouTubeMusicService.searchTracks(q)
        if (results && results.length > 0) {
          for (const item of results) {
            if (targetDuration && targetDuration > 0 && item.durationSeconds > 0) {
              const diff = Math.abs(item.durationSeconds - targetDuration)
              if (diff < bestDiff && diff <= 15) {
                bestDiff = diff
                bestMatchId = item.id
                if (diff <= 3) return bestMatchId
              }
            } else {
              return item.id
            }
          }
        }
        if (bestMatchId && bestDiff <= 3) return bestMatchId
      } catch {
        // Lanjut ke variasi query berikutnya
      }
    }

    return bestMatchId
  }

  /**
   * Resolve Direct Fast Stream Audio URL
   * Tangguh menangani ID YouTube 11 chars, ID Deezer (dz_...), maupun katalog non-YT
   */
  static async resolveStreamUrl(
    trackId: string,
    title?: string,
    artist?: string,
    targetDuration?: number
  ): Promise<string | null> {
    const cacheKey = `puki_stream_${trackId}`
    const cached = this.cache.get(cacheKey)
    if (cached && Date.now() - cached.timestamp < 3 * 3600 * 1000) {
      return cached.url
    }

    let effectiveVideoId = trackId
    const isDirectYt = this.isYouTubeVideoId(trackId)

    // 1. Jika ID bukan format YouTube Video ID (misal dz_..., numerik, atau custom sync ID)
    if (!isDirectYt) {
      const mappingKey = `puki_map_yt_${trackId}`
      const cachedYtId = localStorage.getItem(mappingKey)

      if (cachedYtId && this.isYouTubeVideoId(cachedYtId)) {
        effectiveVideoId = cachedYtId
      } else if (title && artist) {
        const matched = await this.matchTrackToYouTubeVideoId(title, artist, targetDuration)
        if (matched) {
          effectiveVideoId = matched
          localStorage.setItem(mappingKey, matched)
        }
      }
    }

    // 2. Tembak stream direct via InnerTube (VISIONOS -> IOS -> ANDROID_VR -> ANDROID)
    let streamUrl: string | null = null
    if (this.isYouTubeVideoId(effectiveVideoId)) {
      streamUrl = await this.fetchInnerTubeDirect(effectiveVideoId)
    }

    // 3. Jika stream gagal dan kita punya title + artist, coba pencarian alternatif (auto-recovery)
    if (!streamUrl && title && artist && isDirectYt) {
      const fallbackYtId = await this.matchTrackToYouTubeVideoId(title, artist, targetDuration)
      if (fallbackYtId && fallbackYtId !== effectiveVideoId) {
        streamUrl = await this.fetchInnerTubeDirect(fallbackYtId)
      }
    }

    if (streamUrl) {
      this.cache.set(cacheKey, { url: streamUrl, timestamp: Date.now() })
      return streamUrl
    }

    return null
  }
}
