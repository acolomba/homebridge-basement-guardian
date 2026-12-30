// SPDX-License-Identifier: MIT

/**
 * Copyright (c) 2026 Alessandro Colomba
 */

/**
 * @fileoverview Shadow payloads recorded from one real HALO50 (firmware
 * 1.36.1) on 2026-12-30, for the HALO adapter's tests.
 *
 * The values are verbatim except for the MAC address, the serial number, and
 * the controller's LAN address, which are replaced with documentation values.
 * Nothing here identifies an account or a home.
 */

/** `state.reported.data` from a full shadow `get/accepted` with the pump idle. */
export const RECORDED_IDLE_DATA: Readonly<Record<string, unknown>> = {
  offline: false,
  mcu_target_version: '1.36.1',
  pump_health: 'good',
  leak_uamps: 132,
  water_level: 1,
  temperature: 29,
  pump_state: 'off',
  alarms: [],
  siren_disable: false,
  siren_active: false,
  pwr_sig_updated: true,
  siren_mute: 0,
  volts: 124.6,
  power_on_time: 131136556,
  pump_cycles: 37665,
  relay_cycles: 1,
  tests: 338,
  pump_on_time: 141885,
  watth: 741.7,
  alerts: {
    crit: [],
    warn: [],
  },
  systest_period: 604800,
  systest_sched: 1798817627,
  relay_cycles_crit: false,
  relay_cycles_warn: false,
  pump_cycles_crit: false,
  pump_cycles_warn: false,
  power_factor: 0.9800000190734863,
  alertValues: {
    warn: {},
  },
};

/** `state.reported.state`, which the snapshot carries as device metadata. */
export const RECORDED_IDLE_METADATA: Readonly<Record<string, unknown>> = {
  up_time: 2117598,
  mcu_firmware_version: '1.36.1',
  tz: 'America.New_York',
  wifi: {
    ip_address: '192.0.2.10',
    network: 'Network Error',
    signal_rssi: -50,
  },
  local_ota_enabled: false,
  test_api_enabled: false,
  boot_reason: 'recovery',
  mfg_date: '',
  inst_date: '20221104',
  sys_metrics_period: 0,
  brand: 'WYN1',
};

/**
 * The `state` section of every `update/accepted` message, in order, around one
 * forced system test sent as `{"desiredData":{"pump_state":"test"}}`.
 *
 * The cloud reflects the desired value and clears it within a second, the
 * device reports `test` one second later, and `off` about twelve seconds after
 * that with `tests` advanced by one.
 */
export const RECORDED_SELF_TEST_UPDATES: readonly Readonly<Record<string, unknown>>[] = [
  {
    desired: {
      data: {
        pump_state: 'test',
      },
    },
  },
  {
    desired: {
      data: {
        pump_state: null,
      },
    },
  },
  {
    reported: {
      data: {
        pump_state: 'test',
      },
    },
  },
  {
    reported: {
      data: {
        water_level: 0,
        pump_state: 'off',
        power_on_time: 131137326,
        pump_on_time: 141885,
        pump_cycles: 37665,
        relay_cycles: 1,
        tests: 339,
        watth: 742.5,
        volts: 122.30000305175781,
        leak_uamps: 146,
        power_factor: 0.8899999856948853,
        temperature: 28,
      },
    },
  },
  {
    reported: {
      data: {
        relay_cycles_crit: false,
        relay_cycles_warn: false,
        pump_cycles_crit: false,
        pump_cycles_warn: false,
      },
    },
  },
];

/**
 * Consecutive `water_level` patches recorded over six seconds with the pit
 * near empty. The air switch reports 0 and 1 alternately at the boundary.
 */
export const RECORDED_LOW_LEVEL_FLICKER: readonly number[] = [0, 0, 0, 0, 1, 0, 1, 1, 0, 1, 0, 1, 1];
