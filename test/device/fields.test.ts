// SPDX-License-Identifier: MIT

/**
 * Copyright (c) 2026 Alessandro Colomba
 */

/** @fileoverview Verifies the shared field shape checks and strict field readers. */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  booleanField,
  numberField,
  optionalNumber,
  optionalNumberField,
  optionalString,
  optionalStringField,
  requiredBoolean,
  requiredEnum,
  requiredNumber,
  requiredString,
  stringField,
  violationsOf,
} from '../../src/device/fields.js';

describe('checks', () => {
  test('requiredBoolean answers missing, wrong-type, and nothing for a boolean', () => {
    // act
    const answers = [{}, { f: 1 }, { f: true }].map((data) => requiredBoolean('f')(data));

    // assert
    assert.deepStrictEqual(answers, [{ field: 'f', reason: 'missing' }, { field: 'f', reason: 'wrong-type' }, undefined]);
  });

  test('requiredEnum answers missing, wrong-type, out-of-domain, and nothing for a legal code', () => {
    // act
    const answers = [{}, { f: '1' }, { f: 2 }, { f: 1 }].map((data) => requiredEnum('f', new Set([1]))(data));

    // assert
    assert.deepStrictEqual(answers, [
      { field: 'f', reason: 'missing' },
      { field: 'f', reason: 'wrong-type' },
      { field: 'f', reason: 'out-of-domain' },
      undefined,
    ]);
  });

  test('requiredNumber answers missing, wrong-type, and nothing for a number', () => {
    // act
    const answers = [{}, { f: '1' }, { f: 1 }].map((data) => requiredNumber('f')(data));

    // assert
    assert.deepStrictEqual(answers, [{ field: 'f', reason: 'missing' }, { field: 'f', reason: 'wrong-type' }, undefined]);
  });

  test('requiredString answers missing, wrong-type, out-of-domain, and nothing for a legal or unconstrained string', () => {
    // act
    const constrained = [{}, { f: 1 }, { f: 'b' }, { f: 'a' }].map((data) => requiredString('f', new Set(['a']))(data));
    const unconstrained = requiredString('f')({ f: 'anything' });

    // assert
    assert.deepStrictEqual(constrained, [
      { field: 'f', reason: 'missing' },
      { field: 'f', reason: 'wrong-type' },
      { field: 'f', reason: 'out-of-domain' },
      undefined,
    ]);
    assert.strictEqual(unconstrained, undefined);
  });

  test('optionalNumber and optionalString accept an absent field and refuse a wrong type', () => {
    // act
    const answers = [
      optionalNumber('f')({}),
      optionalNumber('f')({ f: 'x' }),
      optionalNumber('f')({ f: 1 }),
      optionalString('f')({}),
      optionalString('f')({ f: 1 }),
      optionalString('f')({ f: 'x' }),
    ];

    // assert
    assert.deepStrictEqual(answers, [undefined, { field: 'f', reason: 'wrong-type' }, undefined, undefined, { field: 'f', reason: 'wrong-type' }, undefined]);
  });

  test('violationsOf stamps each failed check with the scope that owns it', () => {
    // act
    const violations = violationsOf(
      [
        { scope: 'water', check: requiredBoolean('a') },
        { scope: 'pump', check: requiredBoolean('b') },
      ],
      { b: true },
    );

    // assert
    assert.deepStrictEqual(violations, [{ field: 'a', reason: 'missing', scope: 'water' }]);
  });
});

describe('readers', () => {
  test('return the value of the type they read', () => {
    // act
    const values = [
      booleanField({ f: true }, 'f'),
      numberField({ f: 2 }, 'f'),
      stringField({ f: 's' }, 'f'),
      optionalNumberField({ f: 3 }, 'f'),
      optionalStringField({ f: 't' }, 'f'),
    ];

    // assert
    assert.deepStrictEqual(values, [true, 2, 's', 3, 't']);
  });

  test('answers undefined for an absent optional field', () => {
    // act
    const values = [optionalNumberField({}, 'f'), optionalStringField({}, 'f')];

    // assert
    assert.deepStrictEqual(values, [undefined, undefined]);
  });

  for (const [name, read] of [
    ['booleanField', (): unknown => booleanField({ f: 1 }, 'f')],
    ['numberField', (): unknown => numberField({ f: '1' }, 'f')],
    ['stringField', (): unknown => stringField({ f: 1 }, 'f')],
    ['optionalNumberField', (): unknown => optionalNumberField({ f: '1' }, 'f')],
    ['optionalStringField', (): unknown => optionalStringField({ f: 1 }, 'f')],
  ] as const) {
    test(`${name} throws on a value of the wrong type`, () => {
      // act & assert
      assert.throws(read, TypeError);
    });
  }
});
