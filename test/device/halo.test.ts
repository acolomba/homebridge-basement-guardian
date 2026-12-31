// SPDX-License-Identifier: MIT

/**
 * Copyright (c) 2026 Alessandro Colomba
 */

/** @fileoverview Verifies the HALO adapter against payloads recorded from a real HALO50. */

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  HALO_DEVICE_TYPE_ID,
  HALO_DISPLAY_NAME,
  haloFamily,
  PROVISIONAL_HALO_FLOOD_CONFIRMATION_MS,
  PROVISIONAL_HALO_FLOOD_WATER_LEVEL,
} from '../../src/device/halo.js';

import { RECORDED_IDLE_DATA, RECORDED_IDLE_METADATA, RECORDED_LOW_LEVEL_FLICKER, RECORDED_SELF_TEST_UPDATES } from './haloRecordings.js';

import type { HaloDeviceTypeId, HaloDomainState } from '../../src/device/halo.js';
import type { DeviceSnapshot } from '../../src/device/state.js';

void ('wayneWaterHalo' satisfies HaloDeviceTypeId);
// @ts-expect-error the Gemini identity selects a different adapter
void ('wayneWaterGemini' satisfies HaloDeviceTypeId);

const RECEIVED_AT = 1_700_000_000_000;

function buildSnapshot(data: Record<string, unknown>, metadata: Record<string, unknown> = {}): DeviceSnapshot {
  return {
    identity: { deviceId: 'halo-device', deviceTypeId: HALO_DEVICE_TYPE_ID, name: 'Sump Pump', serialNumber: 'WW-HALO-0000000000' },
    connectivity: { connected: true, timestamp: RECEIVED_AT },
    data,
    metadata,
    shadowVersion: undefined,
    deviceTimestamp: RECEIVED_AT,
    receivedAt: RECEIVED_AT,
  };
}

function idleData(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...RECORDED_IDLE_DATA, ...overrides };
}

function without(record: Record<string, unknown>, field: string): Record<string, unknown> {
  const copy = { ...record };
  // eslint-disable-next-line @typescript-eslint/no-dynamic-delete -- the test removes one named field
  delete copy[field];

  return copy;
}

// Deliberately violates the stable-record contract: a scope check reads one
// value and its decoder reads another, exercising the decoder's live guards.
function fieldChangingAfterCheck(record: Record<string, unknown>, field: string, valueAfterCheck: unknown): Record<string, unknown> {
  let checked = false;

  return new Proxy(
    { ...record },
    {
      get(target, property): unknown {
        if (property === field) {
          if (checked) {
            return valueAfterCheck;
          }

          checked = true;
        }

        return Reflect.get(target, property);
      },
    },
  );
}

// Applies each recorded `reported.data` patch in order, the way the device
// state store merges a shadow update, and returns the data after every patch.
function replay(updates: readonly Readonly<Record<string, unknown>>[]): Record<string, unknown>[] {
  let data: Record<string, unknown> = idleData();
  const states: Record<string, unknown>[] = [];

  for (const update of updates) {
    const reported = update.reported as { data?: Record<string, unknown> } | undefined;

    if (reported?.data !== undefined) {
      data = { ...data, ...reported.data };
      states.push(data);
    }
  }

  return states;
}

describe('identity', () => {
  test('names the HALO product, model and device type', () => {
    // act
    const identity = { id: haloFamily.deviceTypeId, name: haloFamily.displayName, model: haloFamily.model, implemented: haloFamily.implemented };

    // assert
    assert.deepStrictEqual(identity, { id: 'wayneWaterHalo', name: HALO_DISPLAY_NAME, model: 'HALO', implemented: true });
  });

  test('backs only the services a single-pump system without a battery has', () => {
    // act
    const services = [...haloFamily.services].sort();

    // assert
    assert.deepStrictEqual(services, [
      'basement-guardian-offline',
      'primary-pump',
      'primary-pump-fault',
      'primary-pump-running',
      'sump-pit-flood',
      'sump-pit-level',
      'system-self-test',
    ]);
  });
});

describe('validate', () => {
  test('accepts the recorded idle shadow', () => {
    // act
    const validation = haloFamily.validate(buildSnapshot(idleData(), { ...RECORDED_IDLE_METADATA }));

    // assert
    assert.deepStrictEqual(validation, { valid: true });
  });

  test('accepts every state the recorded self-test passed through', () => {
    // act
    const verdicts = replay(RECORDED_SELF_TEST_UPDATES).map((data) => haloFamily.validate(buildSnapshot(data)).valid);

    // assert
    assert.ok(verdicts.length > 0);
    assert.ok(verdicts.every(Boolean));
  });

  test('refuses a Gemini thermometer code as a HALO water level', () => {
    // act
    const validation = haloFamily.validate(buildSnapshot(idleData({ water_level: 31 })));

    // assert
    assert.deepStrictEqual(validation, { valid: false, violations: [{ field: 'water_level', reason: 'out-of-domain', scope: 'water' }] });
  });

  test('refuses an unknown pump_state for both the pump and the self-test scopes', () => {
    // act
    const validation = haloFamily.validate(buildSnapshot(idleData({ pump_state: 'auto' })));

    // assert
    assert.deepStrictEqual(validation, {
      valid: false,
      violations: [
        { field: 'pump_state', reason: 'out-of-domain', scope: 'pump' },
        { field: 'pump_state', reason: 'out-of-domain', scope: 'self-test' },
      ],
    });
  });

  test('names each missing required field with the scope it owns', () => {
    // arrange
    const data = ['pump_health', 'alerts', 'siren_mute', 'siren_active', 'offline'].reduce(without, idleData());

    // act
    const validation = haloFamily.validate(buildSnapshot(data));

    // assert
    assert.deepStrictEqual(validation, {
      valid: false,
      violations: [
        { field: 'pump_health', reason: 'missing', scope: 'fault' },
        { field: 'alerts', reason: 'missing', scope: 'fault' },
        { field: 'siren_mute', reason: 'missing', scope: 'alarm-mute' },
        { field: 'siren_active', reason: 'missing', scope: 'alarm-mute' },
        { field: 'offline', reason: 'missing', scope: 'connectivity' },
      ],
    });
  });

  for (const [label, alerts] of [
    ['not an object', 'none'],
    ['null', null],
    ['crit not an array', { crit: 'rotorLocked', warn: [] }],
    ['warn holding a non-string', { crit: [], warn: [7] }],
  ] as const) {
    test(`refuses alerts that is ${label}`, () => {
      // act
      const validation = haloFamily.validate(buildSnapshot(idleData({ alerts })));

      // assert
      assert.deepStrictEqual(validation, { valid: false, violations: [{ field: 'alerts', reason: 'wrong-type', scope: 'fault' }] });
    });
  }

  for (const [label, metadata, field] of [
    ['wifi that is not an object', { wifi: 'up' }, 'wifi'],
    ['wifi that is null', { wifi: null }, 'wifi'],
    ['a non-number signal_rssi', { wifi: { signal_rssi: '-50' } }, 'wifi.signal_rssi'],
    ['a non-string firmware version', { mcu_firmware_version: 136 }, 'mcu_firmware_version'],
  ] as const) {
    test(`records ${label} as a metadata violation only`, () => {
      // act
      const validation = haloFamily.validate(buildSnapshot(idleData(), metadata));

      // assert
      assert.deepStrictEqual(validation, { valid: false, violations: [{ field, reason: 'wrong-type', scope: 'metadata' }] });
    });
  }
});

describe('decode', () => {
  test('decodes the recorded idle shadow, field by field', () => {
    // arrange
    const expected: HaloDomainState = {
      water: { levelCode: 1, levelPercent: 20, flooded: false },
      pump: { primaryRunning: false, backupRunning: undefined, backupActivatedAt: undefined },
      power: undefined,
      battery: undefined,
      fault: {
        primaryPumpFault: false,
        backupPumpFault: undefined,
        backupPumpFuseBlown: undefined,
        waterSensorFault: undefined,
        controllerLinkPresent: undefined,
      },
      connectivity: { reportedOffline: false },
      'self-test': { running: false, testedAt: undefined },
      'alarm-mute': { muted: false },
      metadata: { mcuFirmwareVersion: '1.36.1', wifiFirmwareVersion: undefined, mcuTargetVersion: undefined, wifiSignalDbm: -50 },
    };

    // act
    const decoded = haloFamily.decode(buildSnapshot(idleData(), { ...RECORDED_IDLE_METADATA }));

    // assert
    assert.deepStrictEqual(decoded, expected);
  });

  test('follows the recorded self-test from test back to off', () => {
    // act
    const phases = replay(RECORDED_SELF_TEST_UPDATES).map((data) => {
      const decoded = haloFamily.decode(buildSnapshot(data));

      return { running: decoded.pump?.primaryRunning, testing: decoded['self-test']?.running };
    });

    // assert
    assert.deepStrictEqual(phases[0], { running: true, testing: true });
    assert.deepStrictEqual(phases.at(-1), { running: false, testing: false });
  });

  test('reports a pump that is on as running and not testing', () => {
    // act
    const decoded = haloFamily.decode(buildSnapshot(idleData({ pump_state: 'on' })));

    // assert
    assert.deepStrictEqual([decoded.pump?.primaryRunning, decoded['self-test']?.running], [true, false]);
  });

  test('maps every water level to a percentage and floods only above the pump-on level', () => {
    // act
    const levels = [0, 1, 2, 3, 4, 5].map((level) => haloFamily.decode(buildSnapshot(idleData({ water_level: level }))).water);

    // assert
    assert.strictEqual(PROVISIONAL_HALO_FLOOD_WATER_LEVEL, 5);
    assert.deepStrictEqual(
      levels.map((water) => [water?.levelPercent, water?.flooded]),
      [
        [0, false],
        [20, false],
        [40, false],
        [60, false],
        [80, false],
        [100, true],
      ],
    );
  });

  test('never floods on the recorded low-level flicker', () => {
    // act
    const flooded = RECORDED_LOW_LEVEL_FLICKER.map((level) => haloFamily.decode(buildSnapshot(idleData({ water_level: level }))).water?.flooded);

    // assert
    assert.ok(flooded.length > 0);
    assert.ok(flooded.every((value) => value === false));
  });

  test('reads any pump health other than good as a pump fault', () => {
    // act
    const fault = haloFamily.decode(buildSnapshot(idleData({ pump_health: 'warn' }))).fault;

    // assert
    assert.strictEqual(fault?.primaryPumpFault, true);
  });

  test('reads a critical alert as a pump fault and a warning as no fault', () => {
    // act
    const critical = haloFamily.decode(buildSnapshot(idleData({ alerts: { crit: ['rotorLocked'], warn: [] } }))).fault;
    const warning = haloFamily.decode(buildSnapshot(idleData({ alerts: { crit: [], warn: ['inflow'] } }))).fault;

    // assert
    assert.deepStrictEqual([critical?.primaryPumpFault, warning?.primaryPumpFault], [true, false]);
  });

  test('reports a nonzero siren_mute as muted', () => {
    // act
    const decoded = haloFamily.decode(buildSnapshot(idleData({ siren_mute: 12 })));

    // assert
    assert.deepStrictEqual(decoded['alarm-mute'], { muted: true });
  });

  test('omits each scope whose own field did not validate, and keeps the rest', () => {
    // act
    const decoded = haloFamily.decode(buildSnapshot(idleData({ water_level: 9, pump_state: 1, pump_health: 0, siren_mute: 'x', offline: 'no' }), { wifi: 1 }));

    // assert
    assert.deepStrictEqual(decoded, {
      water: undefined,
      pump: undefined,
      power: undefined,
      battery: undefined,
      fault: undefined,
      connectivity: undefined,
      'self-test': undefined,
      'alarm-mute': undefined,
      metadata: undefined,
    });
  });

  test('leaves the signal absent when the metadata carries no wifi record', () => {
    // act
    const metadata = haloFamily.decode(buildSnapshot(idleData(), {})).metadata;

    // assert
    assert.deepStrictEqual(metadata, { mcuFirmwareVersion: undefined, wifiFirmwareVersion: undefined, mcuTargetVersion: undefined, wifiSignalDbm: undefined });
  });

  test('throws when alerts changes shape after its scope check', () => {
    // arrange
    const snapshot = buildSnapshot(fieldChangingAfterCheck(idleData(), 'alerts', { crit: 'rotorLocked' }));

    // act & assert
    assert.throws(() => haloFamily.decode(snapshot), TypeError);
  });

  test('throws when pump_health changes type after its scope check', () => {
    // arrange
    const snapshot = buildSnapshot(fieldChangingAfterCheck(idleData(), 'pump_health', 3));

    // act & assert
    assert.throws(() => haloFamily.decode(snapshot), TypeError);
  });
});

describe('capabilities', () => {
  test('offers self-test only', () => {
    // act
    const capabilities = haloFamily.capabilities(haloFamily.decode(buildSnapshot(idleData())));

    // assert
    assert.deepStrictEqual(capabilities, ['self-test']);
  });
});

describe('command', () => {
  test('requests the measured HALO self-test body', () => {
    // act
    const command = haloFamily.command('self-test', true);

    // assert
    assert.deepStrictEqual(command, { desiredData: { pump_state: 'test' } });
  });

  test('refuses to build an alarm-mute command it has never measured', () => {
    // act & assert
    assert.throws(() => haloFamily.command('alarm-mute', true), /no validated alarm-mute command/);
  });
});

describe('flood confirmation', () => {
  test('asks for level 5 to hold for one minute', () => {
    // assert
    assert.deepStrictEqual([haloFamily.floodConfirmationMs, PROVISIONAL_HALO_FLOOD_CONFIRMATION_MS], [60_000, 60_000]);
  });
});
