import { StreamResolverService  } from '../src/services/StreamResolverService'

const videoId = process.argv[2] || 'aqz-KE-bpKQ'
const url = await StreamResolverService.resolveStreamUrl(videoId)
if (!url) {
  console.log('RESOLVE: FAIL (null)')
  process.exit(1)
}
console.log('RESOLVE: OK')
console.log('url:', url.slice(0, 160))
console.log('has cpn:', /[?&]cpn=/.test(url))
const r = await fetch(url, { headers: { Range: 'bytes=0-1023' } })
console.log('CDN:', r.status, r.headers.get('content-range'), r.headers.get('content-type'))
console.log(r.status === 206 ? 'PLAYBACK: OK' : 'PLAYBACK: FAIL')
