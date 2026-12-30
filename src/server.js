const { loadConfig } = require('./config');
const { createStore } = require('./store');
const { createApp, currentManifest } = require('./app');
const { createFixedSelector } = require('./fixed-selector');
const { createSelector } = require('./selector');
const { createLlm } = require('./llm');
const { createTmdb } = require('./tmdb');
const { createAvailability } = require('./availability');
const { createItalianCatalog } = require('./italian-catalog');
const { createStremioAccount, syncAtStartup } = require('./stremio-account');

function buildSelector(config) {
  if (config.selector === 'fixed') return createFixedSelector();
  return createSelector({
    llm: createLlm({ baseUrl: config.llmBaseUrl, apiKey: config.llmApiKey, model: config.llmModel, fetch }),
    tmdb: createTmdb({ apiKey: config.tmdbApiKey, fetch }),
    availability: createAvailability({
      addonUrls: config.streamAddonUrls,
      timeoutMs: config.streamTimeoutMs,
      fetch,
      italianCatalog: config.italianCatalogUrl
        ? createItalianCatalog({ url: config.italianCatalogUrl, fetch, log: console.error })
        : undefined,
    }),
  });
}

function main() {
  let app;
  let config;
  let store;
  let account;
  try {
    config = loadConfig(process.env);
    store = createStore(config.stateFile);
    account = config.stremioAuthKey
      ? createStremioAccount({ authKey: config.stremioAuthKey, addonSecret: config.addonSecret, fetch })
      : undefined;
    app = createApp({ config, store, selector: buildSelector(config), account });
  } catch (err) {
    console.error(err.message);
    process.exit(1);
  }

  app.listen(config.port, () => {
    console.log(`Playlist a tema in ascolto sulla porta ${config.port} (selezionatore: ${config.selector}, righe: ${config.catalogMode})`);
    if (!account) return;
    // All'avvio l'account viene riallineato: lo stato può essere cambiato
    // mentre il servizio era fermo o la chiave non era ancora configurata.
    syncAtStartup({ account, manifest: () => currentManifest({ config, store }) });
  });
}

main();
