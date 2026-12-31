// SPDX-License-Identifier: MIT

/**
 * Copyright (c) 2026 Alessandro Colomba
 */

/**
 * @fileoverview The HALO single-pump system: its identity, the fields it
 * reports, and the family adapter that validates and decodes them.
 *
 * HALO is one AC pump with an integrated controller and an air-switch level
 * sensor. It has no backup pump, no battery, no separate controller link, and
 * no reported mains-power fact: when mains power is lost the controller loses
 * power with the pump and goes offline. The adapter therefore publishes only
 * the services this hardware backs, and every fact it does not report stays
 * `undefined` rather than a quiet default (D-003, D-014).
 *
 * The field meanings below come from one real HALO50 (firmware 1.36.1),
 * recorded from its shadow, and from the HALO50 installation manual
 * (600013-001). The recordings are in `test/fixtures/halo/`.
 *
 * - `water_level` is a plain ordinal from 0 through 5, never Gemini's
 *   thermometer code. The manual starts the pump at level 4 (about 9 in.) and
 *   stops it near 4 in. Level 5 is above the pump-on level, which means water
 *   is rising faster than the pump removes it. That is the provisional flood
 *   threshold, and the raw ordinal publishes beside the verdict so it stays
 *   checkable against a real pit. The recorded pump in fact starts at level
 *   5 and clears the pit in about four seconds, so the family asks the
 *   accessory to report a flood only once level 5 has held for a minute.
 * - `pump_state` is `on`, `off`, or `test`. A forced system test reports
 *   `test` about one second after the command and `off` about twelve seconds
 *   later, and the test runs the one pump.
 * - `pump_health` is `good` on a healthy pump. The controller LED is green,
 *   yellow, or red, and any value other than `good` is read as a pump fault,
 *   so an unknown health value can never pass for a healthy pump.
 * - `alerts.crit` holds the vendor's critical pump conditions (`currentLeak`,
 *   `hiCurrentExceeded`, `rotorLocked`, `powerFactor`, `relayCycleLimit`). Any
 *   entry is a pump fault. `alerts.warn` entries are conditions, not faults,
 *   and stay out of the fault verdict.
 * - The self-test command is `{ "desiredData": { "pump_state": "test" } }`.
 *   The cloud answers `200 {"success":true}`, and the shadow reflects the
 *   desired value and clears it within a second.
 *
 * Alarm mute is not offered. HALO's `siren_mute` takes a mute duration, and no
 * mute command has been measured on hardware, so the adapter reports the mute
 * state and sends no mute command.
 */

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
} from './fields.js';

import type {
  AlarmMuteState,
  ConnectivityState,
  DeviceCapability,
  DeviceFamily,
  DeviceMetadataState,
  FamilyCommand,
  FamilyValidation,
  FaultState,
  FieldScope,
  PumpState,
  ScopedDomainState,
  SelfTestState,
  WaterState,
} from './family.js';
import type { FieldCheck, TelemetryCheck } from './fields.js';
import type { DeviceSnapshot } from './state.js';
import type { ServiceKind } from '../accessories/services.js';

/** The vendor `deviceTypeId` that selects the HALO adapter. */
export type HaloDeviceTypeId = 'wayneWaterHalo';

/** The runtime value of {@link HaloDeviceTypeId}, for comparing a discovered `deviceTypeId`. */
export const HALO_DEVICE_TYPE_ID: HaloDeviceTypeId = 'wayneWaterHalo';

/** The product name shown in a log line. */
export const HALO_DISPLAY_NAME = 'Wayne Water HALO';

/** HALO's decoded domain state, in the family-neutral scoped shape. */
export type HaloDomainState = ScopedDomainState;

/** The highest `water_level` ordinal HALO reports. */
const HALO_MAX_WATER_LEVEL = 5;

/**
 * The provisional flood threshold: the one level above the pump-on level 4.
 *
 * Exported so the one gate still open on it closes with a single reviewable
 * edit here, the same way Gemini's ladder lives in `./waterLevel.js`.
 */
export const PROVISIONAL_HALO_FLOOD_WATER_LEVEL = 5;

/** How long level 5 must persist before HALO reports a flood. Provisional, like the level. */
export const PROVISIONAL_HALO_FLOOD_CONFIRMATION_MS = 60_000;

const WATER_LEVEL_VALUES: ReadonlySet<number> = new Set([0, 1, 2, 3, 4, 5]);
const PUMP_STATE_VALUES: ReadonlySet<string> = new Set(['on', 'off', 'test']);
const HEALTHY_PUMP = 'good';

// `alerts` is one object holding two string arrays. A value of any other shape
// is refused whole, because a partly-read alert list could drop the one
// critical condition that matters.
function isStringArray(value: unknown): value is readonly string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string');
}

function isAlerts(value: unknown): value is { crit: readonly string[]; warn: readonly string[] } {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const { crit, warn } = value as Record<string, unknown>;

  return isStringArray(crit) && isStringArray(warn);
}

const requiredAlerts: FieldCheck = (data) => {
  if (!('alerts' in data)) {
    return { field: 'alerts', reason: 'missing' };
  }

  return isAlerts(data.alerts) ? undefined : { field: 'alerts', reason: 'wrong-type' };
};

// `wifi` is an optional nested record whose only read member is
// `signal_rssi`. A `wifi` that is not a record, or an `signal_rssi` that is
// not a number, is a metadata violation and blanks nothing else.
const optionalWifiSignal: FieldCheck = (metadata) => {
  if (!('wifi' in metadata)) {
    return undefined;
  }

  const wifi = metadata.wifi;

  if (typeof wifi !== 'object' || wifi === null) {
    return { field: 'wifi', reason: 'wrong-type' };
  }

  return optionalNumber('signal_rssi')(wifi as Record<string, unknown>) === undefined ? undefined : { field: 'wifi.signal_rssi', reason: 'wrong-type' };
};

// `pump_state` answers two scopes, so it is checked once for each: a
// malformed value withdraws both the running verdict and the self-test state.
const TELEMETRY_CHECKS: readonly TelemetryCheck[] = [
  { scope: 'water', check: requiredEnum('water_level', WATER_LEVEL_VALUES) },
  { scope: 'pump', check: requiredString('pump_state', PUMP_STATE_VALUES) },
  { scope: 'fault', check: requiredString('pump_health') },
  { scope: 'fault', check: requiredAlerts },
  { scope: 'self-test', check: requiredString('pump_state', PUMP_STATE_VALUES) },
  { scope: 'alarm-mute', check: requiredNumber('siren_mute') },
  { scope: 'alarm-mute', check: requiredBoolean('siren_active') },
  { scope: 'connectivity', check: requiredBoolean('offline') },
];

const METADATA_CHECKS: readonly TelemetryCheck[] = [
  { scope: 'metadata', check: optionalString('mcu_firmware_version') },
  { scope: 'metadata', check: optionalWifiSignal },
];

function validate(snapshot: DeviceSnapshot): FamilyValidation {
  const violations = [...violationsOf(TELEMETRY_CHECKS, snapshot.data), ...violationsOf(METADATA_CHECKS, snapshot.metadata)];

  return violations.length === 0 ? { valid: true } : { valid: false, violations };
}

function alertsField(data: Readonly<Record<string, unknown>>): { crit: readonly string[]; warn: readonly string[] } {
  const alerts = data.alerts;

  if (!isAlerts(alerts)) {
    throw new TypeError('decode() expected alerts to hold crit and warn string arrays; validate() must reject this snapshot first');
  }

  return alerts;
}

function decodeWater(data: Readonly<Record<string, unknown>>): WaterState {
  const levelCode = numberField(data, 'water_level');

  return {
    levelCode,
    levelPercent: (levelCode * 100) / HALO_MAX_WATER_LEVEL,
    flooded: levelCode >= PROVISIONAL_HALO_FLOOD_WATER_LEVEL,
  };
}

// A test runs the one pump, so `test` counts as running, exactly as the
// recorded test drew current and advanced `power_on_time`.
function decodePump(data: Readonly<Record<string, unknown>>): PumpState {
  return { primaryRunning: stringField(data, 'pump_state') !== 'off', backupRunning: undefined, backupActivatedAt: undefined };
}

function decodeFault(data: Readonly<Record<string, unknown>>): FaultState {
  const healthy = stringField(data, 'pump_health') === HEALTHY_PUMP;

  return {
    primaryPumpFault: !healthy || alertsField(data).crit.length > 0,
    backupPumpFault: undefined,
    backupPumpFuseBlown: undefined,
    waterSensorFault: undefined,
    controllerLinkPresent: undefined,
  };
}

// HALO reports no last-test timestamp, only a count and the next scheduled
// test, so `testedAt` stays absent.
function decodeSelfTest(data: Readonly<Record<string, unknown>>): SelfTestState {
  return { running: stringField(data, 'pump_state') === 'test', testedAt: undefined };
}

// `siren_mute` is a remaining mute duration, zero when not muted.
function decodeAlarmMute(data: Readonly<Record<string, unknown>>): AlarmMuteState {
  return { muted: numberField(data, 'siren_mute') !== 0 };
}

function decodeConnectivity(data: Readonly<Record<string, unknown>>): ConnectivityState {
  return { reportedOffline: booleanField(data, 'offline') };
}

function decodeMetadata(metadata: Readonly<Record<string, unknown>>): DeviceMetadataState {
  const wifi = metadata.wifi;

  return {
    mcuFirmwareVersion: optionalStringField(metadata, 'mcu_firmware_version'),
    wifiFirmwareVersion: undefined,
    mcuTargetVersion: undefined,
    wifiSignalDbm: typeof wifi === 'object' && wifi !== null ? optionalNumberField(wifi as Record<string, unknown>, 'signal_rssi') : undefined,
  };
}

function untrustedScopesOf(data: Readonly<Record<string, unknown>>): ReadonlySet<FieldScope> {
  return new Set(violationsOf(TELEMETRY_CHECKS, data).map((violation) => violation.scope));
}

// HALO reports no mains, battery, backup pump, or controller link, so those
// scopes are absent on every snapshot. No service reading them is published
// for this family, so their absence never reads as a stale value.
function decode(snapshot: DeviceSnapshot): HaloDomainState {
  const { data, metadata } = snapshot;
  const untrusted = untrustedScopesOf(data);

  return {
    water: untrusted.has('water') ? undefined : decodeWater(data),
    pump: untrusted.has('pump') ? undefined : decodePump(data),
    power: undefined,
    battery: undefined,
    fault: untrusted.has('fault') ? undefined : decodeFault(data),
    connectivity: untrusted.has('connectivity') ? undefined : decodeConnectivity(data),
    'self-test': untrusted.has('self-test') ? undefined : decodeSelfTest(data),
    'alarm-mute': untrusted.has('alarm-mute') ? undefined : decodeAlarmMute(data),
    metadata: violationsOf(METADATA_CHECKS, metadata).length === 0 ? decodeMetadata(metadata) : undefined,
  };
}

const CAPABILITIES: readonly DeviceCapability[] = ['self-test'];

function capabilities(): readonly DeviceCapability[] {
  return CAPABILITIES;
}

// Only `true` is ever requested for self-test: the device ends a test on its
// own and has no cancel command. Alarm mute has no measured HALO command, and
// its Switch is never published for this family, so a request for it is a
// programming error rather than a command to guess at.
function command(capability: DeviceCapability): FamilyCommand {
  if (capability === 'self-test') {
    return { desiredData: { pump_state: 'test' } };
  }

  throw new Error('HALO has no validated alarm-mute command');
}

const SERVICES: ReadonlySet<ServiceKind> = new Set<ServiceKind>([
  'sump-pit-flood',
  'sump-pit-level',
  'primary-pump',
  'primary-pump-running',
  'system-self-test',
  'primary-pump-fault',
  'basement-guardian-offline',
]);

/** The HALO family adapter: strict validation, field-by-field decoding, and its one official command. */
export const haloFamily: DeviceFamily<HaloDomainState> = {
  deviceTypeId: HALO_DEVICE_TYPE_ID,
  displayName: HALO_DISPLAY_NAME,
  model: 'HALO',
  implemented: true,
  services: SERVICES,
  // On a real HALO50 the pump starts at level 5, so level 5 appears for under
  // a second on every run. A flood is level 5 held for a minute: the pump is
  // not keeping up.
  floodConfirmationMs: PROVISIONAL_HALO_FLOOD_CONFIRMATION_MS,
  validate,
  decode,
  capabilities,
  command,
};
