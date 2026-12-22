import test from 'node:test';
import assert from 'node:assert/strict';
import { wideAreas } from '../public/area-hint.js';

test('a city beside a suburb is pointed out, and a city alone is taken as meant', () => {
  assert.deepEqual(wideAreas('Sea Point, Cape Town'), { places: ['Cape Town'], rest: ['Sea Point'] });
  assert.deepEqual(wideAreas(' Umhlanga ,durban, KwaZulu Natal,'), { places: ['durban', 'KwaZulu Natal'], rest: ['Umhlanga'] });
  for (const text of ['', 'Cape Town', 'Cape Town, Durban', 'Sea Point, Green Point', 'Sea Point Cape Town', 'Centurion, Sandton', 'East London']) {
    assert.equal(wideAreas(text), null, text);
  }
});
