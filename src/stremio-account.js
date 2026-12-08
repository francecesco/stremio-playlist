const API_BASE = 'https://api.strem.io/api';
const REQUEST_TIMEOUT_MS = 10000;

function syncError(message, cause) {
  return Object.assign(new Error(message, { cause }), { code: 'stremio_sync_failed' });
}

/**
 * Tiene allineata la raccolta di addon dell'account Stremio.
 *
 * Stremio salva una copia del manifest quando l'addon viene installato e non
 * la rilegge: una playlist creata o eliminata si vede solo se quella copia
 * viene aggiornata nell'account. La home, inoltre, mostra le righe nell'ordine
 * degli addon: per averle in cima l'addon deve essere il primo.
 *
 * @param {{authKey: string, addonSecret: string, fetch: typeof fetch}} options
 */
function createStremioAccount({ authKey, addonSecret, fetch }) {
  async function call(method, type, params) {
    let response;
    try {
      response = await fetch(`${API_BASE}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ type, authKey, ...params }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (err) {
      throw syncError('L\'account Stremio non è raggiungibile.', err);
    }
    if (!response.ok) throw syncError(`Stremio ha risposto con un errore (HTTP ${response.status}).`);

    let data;
    try {
      data = await response.json();
    } catch (err) {
      throw syncError('Stremio ha risposto in un formato inatteso.', err);
    }
    if (data && data.error) {
      const detail = String(data.error.message || 'errore sconosciuto').split(authKey).join('…');
      throw syncError(`Stremio ha rifiutato la richiesta: ${detail}`);
    }
    if (!data || typeof data.result !== 'object' || data.result === null) {
      throw syncError('Stremio ha risposto in un formato inatteso.');
    }
    return data.result;
  }

  // L'host con cui l'addon è stato installato non è noto al servizio: la voce
  // si riconosce dal segmento segreto, che è unico.
  const ownSuffix = `/${addonSecret}/manifest.json`;
  const isOurs = (addon) => addon != null && typeof addon.transportUrl === 'string' && addon.transportUrl.endsWith(ownSuffix);

  return {
    /**
     * Scrive nell'account il manifest indicato e porta l'addon al primo posto.
     * Gli altri addon restano invariati e nello stesso ordine tra loro.
     * @param {object} manifest
     */
    async sync(manifest) {
      const { addons } = await call('addonCollectionGet', 'AddonCollectionGet', { update: true });
      if (!Array.isArray(addons)) throw syncError('Stremio ha risposto in un formato inatteso.');

      const index = addons.findIndex(isOurs);
      if (index === -1) {
        throw syncError('L\'addon non è installato nell\'account Stremio: installalo una volta dal suo indirizzo.');
      }
      if (index === 0 && JSON.stringify(addons[0].manifest) === JSON.stringify(manifest)) return;

      const updated = [
        { ...addons[index], manifest },
        ...addons.filter((_, i) => i !== index),
      ];
      const result = await call('addonCollectionSet', 'AddonCollectionSet', { addons: updated });
      if (result.success !== true) throw syncError('Stremio non ha salvato l\'elenco degli addon.');
    },
  };
}

module.exports = { createStremioAccount };
