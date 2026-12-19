import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Game, calculatePoints, parseGuess, UNIT_FACTORS } from '../game.js';
import { challengeDateKey, normalizeCities, seededRandom, selectCityPairs, selectDailyCityPairs, selectPracticeCityPairs, calculateDistance, routeMidpoint, fetchCityPairs } from '../questions.js';

const rounds = Array.from({ length: 5 }, () => ({ distanceKm: 1000 }));

test('score is symmetric, bounded, and rejects invalid distances', () => {
    for (const [guess, score] of [[1000, 200], [900, 181], [1100, 181], [500, 103], [1500, 103], [0, 6], [5000, 0]]) assert.equal(calculatePoints(guess, 1000), score);
    for (const [a, b] of [[NaN, 100], [Infinity, 100], [10, 0], [10, NaN], [-1, 100]]) assert.throws(() => calculatePoints(a, b));
});
test('soft floor gives short routes more leeway while leaving a long-route example unchanged', () => {
    assert.equal(calculatePoints(13, 213), 78);
    assert.equal(calculatePoints(413, 213), 78);
    assert.equal(calculatePoints(700, 500), 128);
    assert.equal(calculatePoints(1200, 1000), 161);
    assert.equal(calculatePoints(11500, 10000), 170);
});
test('input validation rejects blank, partial, negative and non-finite values', () => {
    for (const input of ['', ' ', '12oops', '-1', '0', 'Infinity', '1e999', '0x10', '0b100', '1,000']) assert.equal(parseGuess(input, 'km'), null);
    assert.equal(parseGuess('1', 'toString'), null);
    assert.equal(parseGuess('1', '__proto__'), null);
    assert.equal(parseGuess('1', 'unknown'), null);
    assert.equal(parseGuess('12.5', 'km').km, 12.5);
});
test('all units produce equivalent scores', () => {
    for (const [unit, { factor }] of Object.entries(UNIT_FACTORS)) {
        assert.equal(calculatePoints(parseGuess(String(900 * factor), unit).km, 1000), 181);
    }
});
test('rounds have no deadline and score only one submitted guess', () => {
    const game = new Game();
    game.start(rounds);
    assert.equal(game.mode, 'practice');
    assert.equal(game.challengeDate, null);
    assert.equal(game.deadline, undefined);
    assert.equal(game.submit('1000', 'km').points, 200);
    assert.equal(game.submit('1000', 'km'), null);
    assert.equal(game.score, 200);
    assert.equal(game.results.length, 1);
});
test('invalid guesses leave the round open', () => {
    const game = new Game();
    game.start(rounds);
    assert.equal(game.submit('', 'km'), null);
    assert.equal(game.phase, 'guessing');
    assert.equal(game.submit('1000', 'km').points, 200);
});
test('five-round game, repeated next, summary, and restart have consistent state', () => {
    const game = new Game();
    game.start(rounds, '2026-09-21');
    assert.equal(game.challengeDate, '2026-09-21');
    assert.equal(game.mode, 'daily');
    assert.equal(game.next(), false);
    for (let i = 0; i < 5; i++) {
        assert.equal(game.index, i);
        assert.equal(game.submit('1000', 'km').points, 200);
        assert.equal(game.submit('1000', 'km'), null);
        assert.equal(game.next(), true);
        assert.equal(game.next(), false);
    }
    assert.equal(game.phase, 'summary');
    assert.equal(game.score, 1000);
    game.start(rounds);
    assert.equal(game.score, 0);
    assert.equal(game.index, 0);
    assert.equal(game.phase, 'guessing');
    assert.throws(() => game.start(rounds.slice(1)));
    assert.throws(() => game.start(rounds, '09/21/2026'));
});
test('known great-circle distances and antipodal numerical stability', () => {
    assert.equal(calculateDistance(0, 0, 0, 0), 0);
    assert.ok(Math.abs(calculateDistance(0, 0, 0, 90) - 10007.543) < 0.001);
    assert.ok(Math.abs(calculateDistance(51.5074, -0.1278, 40.7128, -74.006) - 5570.2) < 1);
    assert.ok(Math.abs(calculateDistance(0, 0, 0, 180) - Math.PI * 6371) < 1e-8);
});
test('camera midpoint respects the date line, poles, and antipodes', () => {
    const dateLine = routeMidpoint({ lat: 0, lon: 170 }, { lat: 0, lon: -170 });
    assert.ok(Math.abs(Math.abs(dateLine.lng) - 180) < 1e-8);
    const polar = routeMidpoint({ lat: 80, lon: 0 }, { lat: 80, lon: 180 });
    assert.ok(Math.abs(polar.lat - 90) < 1e-8);
    const antipodes = routeMidpoint({ lat: 0, lon: 0 }, { lat: 0, lon: 180 });
    assert.ok(Number.isFinite(antipodes.lat) && Number.isFinite(antipodes.lng));
});
test('city validation handles malformed data, duplicates and GeoJSON', () => {
    const valid = { name: 'A', latitude: 0, longitude: 0 };
    const records = [null, {}, valid, valid, { name: 'B', lat: '12x', lon: 0 }, { name: 'C', lat: 91, lon: 0 }, { name: 'D', lat: 0, lon: Infinity }, { name: 'E', lat: '', lon: 0 }, { name: 'F', lat: false, lon: 0 }];
    assert.equal(normalizeCities(records).length, 1);
    assert.throws(() => normalizeCities(null));
    assert.equal(normalizeCities({ features: [{ properties: { name: 'City', country: 'Country' }, geometry: { coordinates: [20, 10] } }] })[0].name, 'City, Country');
});
test('routes are unique, nonzero and always a complete game', async () => {
    const raw = JSON.parse(await readFile(new URL('../cities.json', import.meta.url), 'utf8'));
    const cities = normalizeCities(raw);
    assert.equal(cities.length, 243);
    const pairs = selectCityPairs(cities, 5, () => 0);
    assert.equal(pairs.length, 5);
    assert.equal(new Set(pairs.map(p => [p.cityA.name, p.cityB.name].sort().join('|'))).size, 5);
    assert.ok(pairs.every(p => p.distanceKm > 0 && p.distanceKm <= 20016));
    assert.throws(() => selectCityPairs(cities.slice(0, 2)));
    assert.throws(() => selectCityPairs(normalizeCities([{ name: 'A', lat: 0, lon: 0 }, { name: 'B', lat: 0, lon: 0 }]), 1));
});
test('daily routes are repeatable and roll over at midnight Eastern Time', async () => {
    assert.equal(challengeDateKey('2026-07-04T03:59:59Z'), '2026-07-03');
    assert.equal(challengeDateKey('2026-07-04T04:00:00Z'), '2026-07-04');
    assert.equal(challengeDateKey('2026-01-02T04:59:59Z'), '2026-01-01');
    assert.equal(challengeDateKey('2026-01-02T05:00:00Z'), '2026-01-02');
    assert.throws(() => challengeDateKey('not-a-date'));

    const raw = JSON.parse(await readFile(new URL('../cities.json', import.meta.url), 'utf8'));
    const cities = normalizeCities(raw);
    const routeIds = pairs => pairs.map(pair => `${pair.cityA.name}|${pair.cityB.name}`);
    const first = routeIds(selectDailyCityPairs(cities, '2026-09-21'));
    assert.deepEqual(routeIds(selectDailyCityPairs(cities, '2026-09-21')), first);
    assert.notDeepEqual(routeIds(selectDailyCityPairs(cities, '2026-09-22')), first);
    assert.throws(() => selectDailyCityPairs(cities, 'September 21'));
    assert.deepEqual(Array.from({ length: 4 }, seededRandom('same seed')), Array.from({ length: 4 }, seededRandom('same seed')));
});
test('practice routes exclude today’s daily pairs without changing the daily selection', async () => {
    const raw = JSON.parse(await readFile(new URL('../cities.json', import.meta.url), 'utf8'));
    const cities = normalizeCities(raw);
    const date = '2026-09-22';
    const key = ({ cityA, cityB }) => [cityA.name, cityB.name].sort().join('|');
    const daily = selectDailyCityPairs(cities, date);
    const practice = selectPracticeCityPairs(cities, date, 5, seededRandom('practice test'));
    assert.equal(practice.length, 5);
    assert.equal(new Set(practice.map(key)).size, 5);
    assert.ok(practice.every(pair => !new Set(daily.map(key)).has(key(pair))));
    assert.deepEqual(selectDailyCityPairs(cities, date).map(key), daily.map(key));
});
test('loader propagates HTTP, JSON and insufficient-data failures for the retry UI', async () => {
    const original = globalThis.fetch;
    try {
        globalThis.fetch = async () => ({ ok: false, status: 503 });
        await assert.rejects(fetchCityPairs(), /503/);
        globalThis.fetch = async () => ({ ok: true, json: async () => { throw new SyntaxError('Invalid JSON'); } });
        await assert.rejects(fetchCityPairs(), /Invalid JSON/);
        globalThis.fetch = async () => ({ ok: true, json: async () => [] });
        await assert.rejects(fetchCityPairs(), /Not enough/);
    } finally { globalThis.fetch = original; }
});

test('normalized cities retain separate country and city labels for narrow screens', () => {
    const [city] = normalizeCities([{ name: '  São Tomé  ', country: ' São Tomé and Príncipe ', lat: 0.33, lon: 6.73 }]);
    assert.equal(city.cityName, 'São Tomé');
    assert.equal(city.country, 'São Tomé and Príncipe');
    assert.equal(city.name, 'São Tomé, São Tomé and Príncipe');
});
