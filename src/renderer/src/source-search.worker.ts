import { locateSourceMatch, searchSource, type SearchPageCache, type SearchRequest, type SearchResponse, type SourceSearchResult } from '../../shared/sourceSearch'

let source: Extract<SearchRequest, { type: 'search' }> | undefined
let result: SourceSearchResult | undefined
const cache: SearchPageCache = { page: -1, lines: [] }
const send = (message: SearchResponse) => self.postMessage(message)

self.onmessage = async ({ data }: MessageEvent<SearchRequest>) => {
  try {
    if (data.type === 'search') {
      source = data
      result = await searchSource(data.file, data.index, data.query, progress => send({ type: 'progress', progress }))
      send({ type: 'done', count: result.count, firstLine: result.firstLine })
    } else if (source && result) {
      const line = await locateSourceMatch(source.file, source.index, source.query, result, data.ordinal, cache)
      send({ type: 'located', ordinal: data.ordinal, line })
    }
  } catch (error) {
    send({ type: 'error', message: (error as Error).message })
  }
}
