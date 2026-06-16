import { AbstractControl, FormGroup, ValidationErrors, ValidatorFn } from '@angular/forms';

/** String-shaped reactive form value (base + dynamic keys). */
export interface InvoiceReviewFormValue {
  invoiceNumber: string;
  vendorName: string;
  invoiceDate: string;
  dueDate: string;
  subtotal: string;
  taxAmount: string;
  totalAmount: string;
  currency: string;
  [key: string]: string;
}

/** Prepared payload for T27 save/audit (no HTTP here). */
export interface PreparedReviewPayload {
  readonly invoiceId: string;
  readonly normalizedFields: Record<string, string>;
  readonly changedFields: Record<string, { readonly from: string; readonly to: string }>;
  readonly changedCount: number;
}

export function normalizeDateForDateInput(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  const s = String(value).trim();
  if (!s) {
    return '';
  }
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return s;
  }
  const isoPrefix = s.match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoPrefix) {
    return isoPrefix[1];
  }
  const d = new Date(s);
  if (!Number.isNaN(d.getTime())) {
    return d.toISOString().slice(0, 10);
  }
  return s;
}

export function normalizeAmountForInput(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'number' && !Number.isNaN(value)) {
    return String(value);
  }
  const s = String(value).replace(/,/g, '').trim();
  if (!s) {
    return '';
  }
  const n = Number(s);
  if (Number.isNaN(n)) {
    return s;
  }
  return String(n);
}

function parseAmount(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const s = String(value).replace(/,/g, '').trim();
  if (s === '') {
    return null;
  }
  const n = Number(s);
  return Number.isNaN(n) ? null : n;
}

/** Required field with numeric, non-negative amount. */
export function requiredNonNegativeAmountValidator(): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const v = control.value;
    if (v === null || v === undefined || String(v).trim() === '') {
      return { required: true };
    }
    const n = parseAmount(v);
    if (n === null) {
      return { numeric: true };
    }
    if (n < 0) {
      return { min: { min: 0, actual: n } };
    }
    return null;
  };
}

/** Empty OK; otherwise must be numeric and non-negative. */
export function optionalNonNegativeAmountValidator(): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const v = control.value;
    if (v === null || v === undefined || String(v).trim() === '') {
      return null;
    }
    const n = parseAmount(v);
    if (n === null) {
      return { numeric: true };
    }
    if (n < 0) {
      return { min: { min: 0, actual: n } };
    }
    return null;
  };
}

/** Empty OK; otherwise exactly 3 letters (any case), normalized to uppercase in payload builder. */
export function optionalCurrencyCodeValidator(): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const v = control.value;
    if (v === null || v === undefined || String(v).trim() === '') {
      return null;
    }
    const s = String(v).trim();
    if (!/^[A-Za-z]{3}$/.test(s)) {
      return { currencyFormat: true };
    }
    return null;
  };
}

function parseDateOnly(value: unknown): Date | null {
  const s = normalizeDateForDateInput(value);
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return null;
  }
  const [y, m, d] = s.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
    return null;
  }
  return dt;
}

/** Due date must not be before invoice date when both are valid YYYY-MM-DD. */
export function dueDateNotBeforeInvoiceDateValidator(): ValidatorFn {
  return (control: AbstractControl): ValidationErrors | null => {
    const group = control as FormGroup;
    const inv = group.get('invoiceDate')?.value;
    const due = group.get('dueDate')?.value;
    if (!inv || !due || String(inv).trim() === '' || String(due).trim() === '') {
      return null;
    }
    const dInv = parseDateOnly(inv);
    const dDue = parseDateOnly(due);
    if (!dInv || !dDue) {
      return null;
    }
    if (dDue.getTime() < dInv.getTime()) {
      return { dueBeforeInvoice: true };
    }
    return null;
  };
}

export function computeChangedFields(
  original: Readonly<Record<string, string>>,
  current: Record<string, string>,
): Record<string, { from: string; to: string }> {
  const keys = new Set([...Object.keys(original), ...Object.keys(current)]);
  const changed: Record<string, { from: string; to: string }> = {};
  for (const key of keys) {
    const from = original[key] ?? '';
    const to = current[key] ?? '';
    if (from !== to) {
      changed[key] = { from, to };
    }
  }
  return changed;
}

export function buildPreparedReviewPayload(
  invoiceId: string,
  formValue: InvoiceReviewFormValue,
  originalSnapshot: Readonly<Record<string, string>> | null,
): PreparedReviewPayload {
  const normalizedFields: Record<string, string> = {};
  for (const [k, v] of Object.entries(formValue)) {
    if (k === 'currency' && v.trim() !== '') {
      normalizedFields[k] = v.trim().toUpperCase();
    } else {
      normalizedFields[k] = v === null || v === undefined ? '' : String(v);
    }
  }
  const changedFields = originalSnapshot
    ? computeChangedFields(originalSnapshot, normalizedFields)
    : {};
  return {
    invoiceId,
    normalizedFields,
    changedFields,
    changedCount: Object.keys(changedFields).length,
  };
}
