const test = require('node:test');
const assert = require('node:assert/strict');
const { createFixedSelector } = require('../src/fixed-selector');

test('il nome è il tema con l’iniziale maiuscola', async () => {
  const { name } = await createFixedSelector().select('prova natale');
  assert.equal(name, 'Prova natale');
});

test('restituisce quattro film e due serie con ID IMDb e locandina', async () => {
  const { items } = await createFixedSelector().select('prova');
  assert.deepEqual(items.map((i) => i.imdbId), [
    'tt0099785', 'tt0319343', 'tt0338348', 'tt0816692', 'tt0903747', 'tt4574334',
  ]);
  assert.deepEqual(items.map((i) => i.type), ['movie', 'movie', 'movie', 'movie', 'series', 'series']);
  for (const item of items) {
    assert.equal(item.poster, `https://images.metahub.space/poster/medium/${item.imdbId}/img`);
    assert.equal(typeof item.name, 'string');
  }
});
