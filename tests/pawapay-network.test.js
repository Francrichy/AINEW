import test from 'node:test';
import assert from 'node:assert/strict';
import { detectTanzaniaCorrespondent } from '../pawapay.js';

test('TCRA 2026 Tanzania mobile prefixes map to supported PawaPay correspondents', () => {
  const cases = [
    ['25561', 'HALOTEL_TZA'], ['25562', 'HALOTEL_TZA'], ['25563', 'HALOTEL_TZA'],
    ['25565', 'TIGO_TZA'], ['25567', 'TIGO_TZA'], ['25570', 'TIGO_TZA'], ['25571', 'TIGO_TZA'], ['25577', 'TIGO_TZA'],
    ['25566', 'AIRTEL_TZA'], ['25568', 'AIRTEL_TZA'], ['25569', 'AIRTEL_TZA'], ['25578', 'AIRTEL_TZA'],
    ['25572', 'VODACOM_TZA'], ['25574', 'VODACOM_TZA'], ['25575', 'VODACOM_TZA'], ['25576', 'VODACOM_TZA'], ['25579', 'VODACOM_TZA']
  ];
  for (const [prefix, correspondent] of cases) {
    assert.equal(detectTanzaniaCorrespondent(prefix + '1234567')?.code, correspondent, prefix);
  }
});

test('unknown or unsupported Tanzanian prefixes are not guessed', () => {
  assert.equal(detectTanzaniaCorrespondent('25573' + '1234567'), null); // TTCL not in current PawaPay MNO list
  assert.equal(detectTanzaniaCorrespondent('25564' + '1234567'), null); // not operational in TCRA 2026 plan
  assert.equal(detectTanzaniaCorrespondent('25560' + '1234567'), null); // reserved
  assert.equal(detectTanzaniaCorrespondent(''), null);
});
