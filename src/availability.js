/** Uno stream è riproducibile se porta un indirizzo http(s) da aprire. */
function isPlayable(stream) {
  return Boolean(stream) && typeof stream.url === 'string' && /^https?:\/\//.test(stream.url);
}

/**
 * Le lingue audio che l'addon dichiara nel testo dello stream, con una riga
 * del tipo "Audio: Italian · English". Null se non ne dichiara.
 */
function declaredAudio(stream) {
  for (const text of [stream.description, stream.title]) {
    const match = typeof text === 'string' && /^\s*Audio:(.*)$/im.exec(text);
    if (match) return match[1].split('·').map((name) => name.trim().toLowerCase());
  }
  return null;
}

/**
 * Che cosa si sa dell'audio di uno stream: 'yes' se è in italiano, o se
 * l'addon non dichiara nulla; 'no' se dichiara solo altre lingue; 'original'
 * se dichiara soltanto l'audio incorporato nel video, di lingua non precisata.
 */
function italianAudio(stream) {
  const audio = declaredAudio(stream);
  if (audio === null || audio.some((name) => name.startsWith('ital'))) return 'yes';
  return audio.includes('originale') ? 'original' : 'no';
}

/**
 * Verifica se un titolo è riproducibile in italiano, interrogando gli addon di
 * streaming con il normale protocollo Stremio.
 * @param {{addonUrls: string[], timeoutMs: number, fetch: typeof fetch, italianCatalog?: {has: (item: object) => Promise<boolean>}}} options
 */
function createAvailability({ addonUrls, timeoutMs, fetch, italianCatalog }) {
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

  // L'audio incorporato di solito è quello originale del film, ma può anche
  // essere il doppiaggio: a dirlo è solo il catalogo italiano, se configurato.
  async function isOriginalItalian(item) {
    if (item.originalLanguage === 'it') return true;
    return italianCatalog ? italianCatalog.has(item) : false;
  }

  return {
    /**
     * Non lancia mai.
     * @param {{imdbId: string, type: 'movie'|'series', originalLanguage?: string|null}} item
     * @returns {Promise<{available: boolean, responded: boolean}>}
     *   responded: almeno un addon ha dato una risposta valida.
     */
    async check(item) {
      let responded = false;
      for (const baseUrl of addonUrls) {
        const streams = await streamsFrom(baseUrl, item);
        if (streams === null) continue;
        responded = true;
        const audio = streams.filter(isPlayable).map(italianAudio);
        if (audio.includes('yes') || (audio.includes('original') && await isOriginalItalian(item))) {
          return { available: true, responded: true };
        }
      }
      return { available: false, responded };
    },
  };
}

module.exports = { createAvailability };
