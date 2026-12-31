// SPDX-License-Identifier: MIT

/**
 * Copyright (c) 2026 Alessandro Colomba
 */

/**
 * @fileoverview The field shape checks and strict field readers every family
 * adapter builds its validation and decoding from.
 *
 * A check answers how one field failed its shape, and the family stamps the
 * scope that field owns onto the answer. A reader runs only after its scope
 * validated, so a reader that throws means the gate above it is broken rather
 * than a value an adapter should guess at (D-014).
 */

import type { FieldScope, FieldViolation, FieldViolationReason } from './family.js';

/** How one field failed, before the scope that owns it is stamped on. */
export interface FieldFault {
  field: string;
  reason: FieldViolationReason;
}

export type FieldCheck = (data: Readonly<Record<string, unknown>>) => FieldFault | undefined;

/** One field's shape check and the scope that stops being trustworthy while that field is invalid (D-04). */
export interface TelemetryCheck {
  // `metadata` names fields with no safety trust scope. Firmware feeds
  // AccessoryInformation; a violation preserves its last valid information without
  // deactivating a safety scope or adding a member to `TrustScope`.
  scope: FieldScope;
  check: FieldCheck;
}

export function requiredBoolean(field: string): FieldCheck {
  return (data) => {
    if (!(field in data)) {
      return { field, reason: 'missing' };
    }

    return typeof data[field] === 'boolean' ? undefined : { field, reason: 'wrong-type' };
  };
}

export function requiredEnum(field: string, legalValues: ReadonlySet<number>): FieldCheck {
  return (data) => {
    if (!(field in data)) {
      return { field, reason: 'missing' };
    }

    const value = data[field];

    if (typeof value !== 'number') {
      return { field, reason: 'wrong-type' };
    }

    return legalValues.has(value) ? undefined : { field, reason: 'out-of-domain' };
  };
}

export function optionalNumber(field: string): FieldCheck {
  return (data) => {
    if (!(field in data)) {
      return undefined;
    }

    return typeof data[field] === 'number' ? undefined : { field, reason: 'wrong-type' };
  };
}

export function optionalString(field: string): FieldCheck {
  return (data) => {
    if (!(field in data)) {
      return undefined;
    }

    return typeof data[field] === 'string' ? undefined : { field, reason: 'wrong-type' };
  };
}

export function violationsOf(checks: readonly TelemetryCheck[], data: Readonly<Record<string, unknown>>): FieldViolation[] {
  const violations: FieldViolation[] = [];

  for (const { scope, check } of checks) {
    const fault = check(data);

    if (fault !== undefined) {
      violations.push({ ...fault, scope });
    }
  }

  return violations;
}

// `decode()` checks each scope's own fields before decoding that scope. These
// guards refuse a field that changes type between its check and its read,
// rather than guessing at a value from a record that stopped being stable.
export function booleanField(data: Readonly<Record<string, unknown>>, field: string): boolean {
  const value = data[field];

  if (typeof value !== 'boolean') {
    throw new TypeError(`decode() expected ${field} to be a boolean; validate() must reject this snapshot first`);
  }

  return value;
}

export function numberField(data: Readonly<Record<string, unknown>>, field: string): number {
  const value = data[field];

  if (typeof value !== 'number') {
    throw new TypeError(`decode() expected ${field} to be a number; validate() must reject this snapshot first`);
  }

  return value;
}

export function optionalNumberField(data: Readonly<Record<string, unknown>>, field: string): number | undefined {
  return field in data ? numberField(data, field) : undefined;
}

export function optionalStringField(data: Readonly<Record<string, unknown>>, field: string): string | undefined {
  if (!(field in data)) {
    return undefined;
  }

  const value = data[field];

  if (typeof value !== 'string') {
    throw new TypeError(`decode() expected ${field} to be a string; validate() must reject this snapshot first`);
  }

  return value;
}

export function requiredString(field: string, legalValues?: ReadonlySet<string>): FieldCheck {
  return (data) => {
    if (!(field in data)) {
      return { field, reason: 'missing' };
    }

    const value = data[field];

    if (typeof value !== 'string') {
      return { field, reason: 'wrong-type' };
    }

    return legalValues === undefined || legalValues.has(value) ? undefined : { field, reason: 'out-of-domain' };
  };
}

export function requiredNumber(field: string): FieldCheck {
  return (data) => {
    if (!(field in data)) {
      return { field, reason: 'missing' };
    }

    return typeof data[field] === 'number' ? undefined : { field, reason: 'wrong-type' };
  };
}

export function stringField(data: Readonly<Record<string, unknown>>, field: string): string {
  const value = data[field];

  if (typeof value !== 'string') {
    throw new TypeError(`decode() expected ${field} to be a string; validate() must reject this snapshot first`);
  }

  return value;
}
