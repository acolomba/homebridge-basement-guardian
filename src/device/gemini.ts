// SPDX-License-Identifier: MIT

/**
 * Copyright (c) 2026 Alessandro Colomba
 */

/**
 * @fileoverview The Gemini dual-pump system: its identity, the fields it
 * reports, and the family adapter that validates and decodes them.
 *
 * The level ladder and the flood threshold live in `./waterLevel.js`, so the one
 * gate that still has to close on them (G-002) closes with a single reviewable
 * edit there. This module keeps the shape check that stops an out-of-domain
 * `water_level` from ever reaching that lookup: refusing an illegal code is a
 * shape check, not a meaning the plugin has not earned yet.
 *
 * `battery_health` and `hours_of_protection` are Gemini value domains, so their
 * meaning stays behind this family boundary in the same way `water_level`'s
 * does.
 */

import { SERVICE_KINDS } from '../accessories/services.js';

import {
  booleanField,
  numberField,
  optionalNumber,
  optionalNumberField,
  optionalString,
  optionalStringField,
  requiredBoolean,
  requiredEnum,
  violationsOf,
} from './fields.js';
import { isPitFlooded, waterLevelPercentage } from './waterLevel.js';

import type {
  AlarmMuteState,
  BatteryState,
  ConnectivityState,
  DeviceCapability,
  DeviceFamily,
  DeviceMetadataState,
  FamilyCommand,
  FamilyValidation,
  FaultState,
  FieldScope,
  PowerState,
  PumpState,
  ScopedDomainState,
  SelfTestState,
  WaterState,
} from './family.js';
import type { TelemetryCheck } from './fields.js';
import type { DeviceSnapshot } from './state.js';

/** The vendor `deviceTypeId` that selects the Gemini adapter. */
export type GeminiDeviceTypeId = 'wayneWaterGemini';

/** Every telemetry field Gemini reports. */
export type GeminiTelemetryField =
  | 'water_level'
  | 'primary_pump_running'
  | 'primary_pump_fault'
  | 'backup_pump_running'
  | 'backup_pump_fault'
  | 'backup_pump_fuse_blown'
  | 'backup_pump_timestamp'
  | 'ac_power'
  | 'battery_charging'
  | 'battery_voltage_low'
  | 'battery_health'
  | 'hours_of_protection'
  | 'water_sensor_fault'
  | 'serial_communications'
  | 'alarm_audio_muted'
  | 'test_running'
  | 'test_timestamp'
  | 'offline';

/** Every device metadata field Gemini reports. */
export type GeminiMetadataField = 'wifi_signal_dbm' | 'mcu_firmware_version' | 'wifi_firmware_version' | 'mcu_target_version';

/**
 * Gemini's decoded domain state.
 *
 * Every group this family publishes is family-neutral, so Gemini's decoded shape
 * is the scoped shape itself. A scope that did not validate is `undefined` here
 * rather than filled with a default (D-014).
 */
export type GeminiDomainState = ScopedDomainState;

// The known enum codes, read from hardware-observed vendor values. `water_level`
// includes 0 even though no hardware evidence validates it as a level yet: this
// is a shape check on what the vendor can legally send, and it is what keeps an
// illegal code away from the level lookup in `./waterLevel.js` (D-014).
const WATER_LEVEL_VALUES: ReadonlySet<number> = new Set([0, 1, 3, 7, 15, 31]);
const BATTERY_HEALTH_VALUES: ReadonlySet<number> = new Set([1, 2, 4, 8, 16, 32]);

// The documented protection-duration estimate each `hours_of_protection` band
// publishes. The band is reported exactly as the vendor sends it, never
// arbitrated against `battery_health` (D-08, D-012).
const PROTECTION_HOURS_PERCENTAGES: ReadonlyMap<number, number> = new Map([
  [1, 25],
  [2, 50],
  [4, 75],
  [8, 100],
]);

// Derived from the band map so the codes the shape check accepts and the codes
// the band lookup answers for cannot drift apart.
const HOURS_OF_PROTECTION_VALUES: ReadonlySet<number> = new Set(PROTECTION_HOURS_PERCENTAGES.keys());

// The `battery_health` codes that mean the backup battery cannot be relied on:
// Replace, Poor, and NotDetected. Okay, Good, and NA do not (D-07; vendor rules
// WW-GEM-ALERT-1, -2, -3, and -11).
const LOW_BATTERY_HEALTH_VALUES: ReadonlySet<number> = new Set([1, 2, 32]);

// `backup_pump_timestamp` and `test_timestamp` are the only two optional
// telemetry fields; every other of the 16 is required.
const TELEMETRY_CHECKS: readonly TelemetryCheck[] = [
  { scope: 'water', check: requiredEnum('water_level', WATER_LEVEL_VALUES) },
  { scope: 'pump', check: requiredBoolean('primary_pump_running') },
  { scope: 'fault', check: requiredBoolean('primary_pump_fault') },
  { scope: 'pump', check: requiredBoolean('backup_pump_running') },
  { scope: 'fault', check: requiredBoolean('backup_pump_fault') },
  { scope: 'fault', check: requiredBoolean('backup_pump_fuse_blown') },
  { scope: 'pump', check: optionalNumber('backup_pump_timestamp') },
  { scope: 'power', check: requiredBoolean('ac_power') },
  { scope: 'battery', check: requiredBoolean('battery_charging') },
  { scope: 'battery', check: requiredBoolean('battery_voltage_low') },
  { scope: 'battery', check: requiredEnum('battery_health', BATTERY_HEALTH_VALUES) },
  { scope: 'battery', check: requiredEnum('hours_of_protection', HOURS_OF_PROTECTION_VALUES) },
  { scope: 'fault', check: requiredBoolean('water_sensor_fault') },
  { scope: 'fault', check: requiredBoolean('serial_communications') },
  { scope: 'alarm-mute', check: requiredBoolean('alarm_audio_muted') },
  { scope: 'self-test', check: requiredBoolean('test_running') },
  // `test_timestamp` belongs to `self-test` and to no other scope. Filed under
  // `pump` a wrong-typed timestamp would deactivate both Pump services and both
  // pump Contact Sensors -- live safety signals -- and the field says nothing
  // about whether a pump is running. It labels a record; it never feeds the
  // running verdict (D-02, D-014).
  { scope: 'self-test', check: optionalNumber('test_timestamp') },
  { scope: 'connectivity', check: requiredBoolean('offline') },
];

// Every metadata field is optional: the vendor omits all four on some
// firmware, and an absent field is not a violation. Firmware feeds
// AccessoryInformation, while none of these fields owns a safety trust scope.
const METADATA_CHECKS: readonly TelemetryCheck[] = [
  { scope: 'metadata', check: optionalNumber('wifi_signal_dbm') },
  { scope: 'metadata', check: optionalString('mcu_firmware_version') },
  { scope: 'metadata', check: optionalString('wifi_firmware_version') },
  { scope: 'metadata', check: optionalString('mcu_target_version') },
];

function validate(snapshot: DeviceSnapshot): FamilyValidation {
  const violations = [...violationsOf(TELEMETRY_CHECKS, snapshot.data), ...violationsOf(METADATA_CHECKS, snapshot.metadata)];

  return violations.length === 0 ? { valid: true } : { valid: false, violations };
}

function protectionHoursPercentage(code: number): number {
  const percentage = PROTECTION_HOURS_PERCENTAGES.get(code);

  if (percentage === undefined) {
    throw new TypeError(`decode() has no protection band for hours_of_protection ${String(code)}; validate() must reject this snapshot first`);
  }

  return percentage;
}

// One strict decoder per scope. Each runs only after its own scope's fields
// validated, so a guard firing here means the gate above it is broken rather
// than a value this module should guess at.
function decodeWater(data: Readonly<Record<string, unknown>>): WaterState {
  const levelCode = numberField(data, 'water_level');

  return { levelCode, levelPercent: waterLevelPercentage(levelCode), flooded: isPitFlooded(levelCode) };
}

function decodePump(data: Readonly<Record<string, unknown>>): PumpState {
  return {
    primaryRunning: booleanField(data, 'primary_pump_running'),
    backupRunning: booleanField(data, 'backup_pump_running'),
    backupActivatedAt: optionalNumberField(data, 'backup_pump_timestamp'),
  };
}

function decodePower(data: Readonly<Record<string, unknown>>): PowerState {
  return { mainsPresent: booleanField(data, 'ac_power') };
}

function decodeBattery(data: Readonly<Record<string, unknown>>): BatteryState {
  const healthCode = numberField(data, 'battery_health');
  const protectionHoursCode = numberField(data, 'hours_of_protection');
  const voltageLow = booleanField(data, 'battery_voltage_low');

  return {
    charging: booleanField(data, 'battery_charging'),
    voltageLow,
    healthCode,
    protectionHoursCode,
    levelPercent: protectionHoursPercentage(protectionHoursCode),
    low: voltageLow || LOW_BATTERY_HEALTH_VALUES.has(healthCode),
  };
}

function decodeFault(data: Readonly<Record<string, unknown>>): FaultState {
  return {
    primaryPumpFault: booleanField(data, 'primary_pump_fault'),
    backupPumpFault: booleanField(data, 'backup_pump_fault'),
    backupPumpFuseBlown: booleanField(data, 'backup_pump_fuse_blown'),
    waterSensorFault: booleanField(data, 'water_sensor_fault'),
    controllerLinkPresent: booleanField(data, 'serial_communications'),
  };
}

function decodeSelfTest(data: Readonly<Record<string, unknown>>): SelfTestState {
  return { running: booleanField(data, 'test_running'), testedAt: optionalNumberField(data, 'test_timestamp') };
}

function decodeAlarmMute(data: Readonly<Record<string, unknown>>): AlarmMuteState {
  return { muted: booleanField(data, 'alarm_audio_muted') };
}

function decodeConnectivity(data: Readonly<Record<string, unknown>>): ConnectivityState {
  return { reportedOffline: booleanField(data, 'offline') };
}

function decodeMetadata(metadata: Readonly<Record<string, unknown>>): DeviceMetadataState {
  return {
    mcuFirmwareVersion: optionalStringField(metadata, 'mcu_firmware_version'),
    wifiFirmwareVersion: optionalStringField(metadata, 'wifi_firmware_version'),
    mcuTargetVersion: optionalStringField(metadata, 'mcu_target_version'),
    wifiSignalDbm: optionalNumberField(metadata, 'wifi_signal_dbm'),
  };
}

// The scopes at least one telemetry field stopped vouching for. Every telemetry
// field now names one, so a violation always costs exactly the scope its own
// field owns and never more (D-014).
function untrustedScopesOf(data: Readonly<Record<string, unknown>>): ReadonlySet<FieldScope> {
  return new Set(violationsOf(TELEMETRY_CHECKS, data).map((violation) => violation.scope));
}

// Device metadata is judged on its own fields, so an invalid command-surface
// field cannot blank the firmware versions.
function isMetadataTrustworthy(metadata: Readonly<Record<string, unknown>>): boolean {
  return violationsOf(METADATA_CHECKS, metadata).length === 0;
}

// Every field is read by its own name, never spread from `snapshot.data` or
// `snapshot.metadata`, so an unread vendor key cannot reach domain state. A
// scope whose own fields did not all validate is absent rather than defaulted,
// so one bad field costs one scope (D-014, RES-01).
function decode(snapshot: DeviceSnapshot): GeminiDomainState {
  const { data, metadata } = snapshot;
  const untrusted = untrustedScopesOf(data);

  return {
    water: untrusted.has('water') ? undefined : decodeWater(data),
    pump: untrusted.has('pump') ? undefined : decodePump(data),
    power: untrusted.has('power') ? undefined : decodePower(data),
    battery: untrusted.has('battery') ? undefined : decodeBattery(data),
    fault: untrusted.has('fault') ? undefined : decodeFault(data),
    connectivity: untrusted.has('connectivity') ? undefined : decodeConnectivity(data),
    'self-test': untrusted.has('self-test') ? undefined : decodeSelfTest(data),
    'alarm-mute': untrusted.has('alarm-mute') ? undefined : decodeAlarmMute(data),
    metadata: isMetadataTrustworthy(metadata) ? decodeMetadata(metadata) : undefined,
  };
}

const CAPABILITIES: readonly DeviceCapability[] = ['self-test', 'alarm-mute'];

// Gemini always reports both capability-backing fields, so no state-dependent
// gating exists yet; the decoded state the interface passes here goes unread.
function capabilities(): readonly DeviceCapability[] {
  return CAPABILITIES;
}

function command(capability: DeviceCapability, requested: boolean): FamilyCommand {
  if (capability === 'self-test') {
    return { desiredData: { test_running: requested } };
  }

  return { desiredData: { alarm_audio_muted: requested } };
}

/** The Gemini family adapter: strict validation, field-by-field decoding, and its two official commands. */
export const geminiFamily: DeviceFamily<GeminiDomainState> = {
  deviceTypeId: 'wayneWaterGemini',
  displayName: 'Wayne Water Gemini',
  model: 'Gemini',
  implemented: true,
  // The dual-pump system with battery backup backs every service.
  services: new Set(SERVICE_KINDS),
  validate,
  decode,
  capabilities,
  command,
};
