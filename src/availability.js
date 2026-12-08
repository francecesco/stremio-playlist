/** Uno stream è riproducibile se porta un indirizzo http(s) da aprire. */
function isPlayable(stream) {
  return Boolean(stream) && typeof stream.url === 'string' && /^https?:\/\//.test(stream.url);
}

/**
 * Verifica se un titolo è riproducibile, interrogando gli addon di streaming
 * con il normale protocollo Stremio.
 * @param {{addonUrls: string[], timeoutMs: number, fetch: typeof fetch}} options
 */
function createAvailability({ addonUrls, timeoutMs, fetch }) {
  /** @returns {Promise<object[]|null>} gli stream, oppure null se l'addon non ha risposto in modo valido */
  async function streamsFrom(baseUrl, item) {
    // Per le serie si verifica il primo episodio della prima stagione.
    const id = item.type === 'series' ? `${item.imdbId}:1:1` : item.imdbId;
    const url = `${baseUrl}/stream/${item.type}/${encodeURIComponent(id)}.json`;
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
      if (!response.ok) return null;
      const body = await response.json();
      return body && Array.isArray(body.streams) ? body.streams : null;
    } catch {
      // Timeout, errore di rete, corpo illeggibile: l'addon conta come muto.
      return null;
    }
  }

  return {
    /**
     * Non lancia mai.
     * @param {{imdbId: string, type: 'movie'|'series'}} item
     * @returns {Promise<{available: boolean, responded: boolean}>}
     *   responded: almeno un addon ha dato una risposta valida.
     */
    async check(item) {
      let responded = false;
      for (const baseUrl of addonUrls) {
        const streams = await streamsFrom(baseUrl, item);
        if (streams === null) continue;
        responded = true;
        if (streams.some(isPlayable)) return { available: true, responded: true };
      }
      return { available: false, responded };
    },
  };
}

module.exports = { createAvailability };
