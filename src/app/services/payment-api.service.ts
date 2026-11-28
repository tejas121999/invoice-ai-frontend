import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable, map } from 'rxjs';
import { APP_CONFIG } from '../core/config/app-config';

export type PaymentStatus = 'pending' | 'successful' | 'failed';

export interface Payment {
  readonly id: number;
  readonly invoiceId: number;
  readonly amount: string;
  readonly currency: string;
  readonly status: PaymentStatus;
  readonly idempotencyKey: string;
  readonly paymentReference: string | null;
  readonly failureReason: string | null;
  readonly createdBy: number;
  readonly attemptedAt: string;
  readonly statusUpdatedAt: string;
  readonly successfulAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreatePaymentPayload {
  readonly amount: string;
  readonly currency: string;
  readonly idempotency_key: string;
  readonly payment_reference?: string;
}

export interface UpdatePaymentStatusPayload {
  readonly status: 'successful' | 'failed';
  readonly payment_reference?: string | null;
  readonly failure_reason?: string | null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function unwrapPayment(value: unknown): Record<string, unknown> {
  const root = asRecord(value);
  if (!root) {
    throw new Error('Invalid payment response.');
  }
  const data = asRecord(root['data']);
  const payment = asRecord(root['payment']);
  const dataPayment = data ? asRecord(data['payment']) : null;
  return dataPayment ?? payment ?? data ?? root;
}

function field(record: Record<string, unknown>, ...keys: string[]): unknown {
  for (const key of keys) {
    if (record[key] !== undefined) {
      return record[key];
    }
  }
  return undefined;
}

function requiredInteger(value: unknown, name: string): number {
  if (typeof value === 'number' && Number.isInteger(value)) {
    return value;
  }
  throw new Error(`Invalid payment response: missing ${name}.`);
}

function requiredTimestamp(value: unknown, name: string): string {
  if (typeof value === 'string' && value.trim()) {
    return value;
  }
  throw new Error(`Invalid payment response: missing ${name}.`);
}

function nullableString(value: unknown): string | null {
  return value === null || value === undefined || value === '' ? null : String(value);
}

function normalizePayment(value: unknown): Payment {
  const raw = unwrapPayment(value);
  const status = field(raw, 'status');
  if (status !== 'pending' && status !== 'successful' && status !== 'failed') {
    throw new Error('Invalid payment response: unsupported status.');
  }
  const amount = field(raw, 'amount');
  const currency = field(raw, 'currency');
  const idempotencyKey = field(raw, 'idempotencyKey', 'idempotency_key');

  if (
    (typeof amount !== 'string' && typeof amount !== 'number') ||
    typeof currency !== 'string' ||
    typeof idempotencyKey !== 'string'
  ) {
    throw new Error('Invalid payment response: missing payment details.');
  }

  const createdBy = field(raw, 'createdBy', 'created_by');
  return {
    id: requiredInteger(field(raw, 'id'), 'id'),
    invoiceId: requiredInteger(field(raw, 'invoiceId', 'invoice_id'), 'invoiceId'),
    amount: String(amount),
    currency,
    status,
    idempotencyKey,
    paymentReference: nullableString(field(raw, 'paymentReference', 'payment_reference')),
    failureReason: nullableString(field(raw, 'failureReason', 'failure_reason')),
    createdBy: requiredInteger(createdBy, 'createdBy'),
    attemptedAt: requiredTimestamp(field(raw, 'attemptedAt', 'attempted_at'), 'attemptedAt'),
    statusUpdatedAt: requiredTimestamp(
      field(raw, 'statusUpdatedAt', 'status_updated_at'),
      'statusUpdatedAt',
    ),
    successfulAt: nullableString(field(raw, 'successfulAt', 'successful_at')),
    createdAt: requiredTimestamp(field(raw, 'createdAt', 'created_at'), 'createdAt'),
    updatedAt: requiredTimestamp(field(raw, 'updatedAt', 'updated_at'), 'updatedAt'),
  };
}

function normalizePaymentList(value: unknown): Payment[] {
  if (Array.isArray(value)) {
    return value.map(normalizePayment);
  }
  const root = asRecord(value);
  const data = root ? asRecord(root['data']) : null;
  const rows =
    (root && Array.isArray(root['payments']) && root['payments']) ||
    (root && Array.isArray(root['items']) && root['items']) ||
    (root && Array.isArray(root['data']) && root['data']) ||
    (data && Array.isArray(data['payments']) && data['payments']) ||
    (data && Array.isArray(data['items']) && data['items']);
  if (!rows) {
    throw new Error('Invalid payment list response.');
  }
  return rows.map(normalizePayment);
}

@Injectable({
  providedIn: 'root',
})
export class PaymentApiService {
  private readonly http = inject(HttpClient);
  private readonly config = inject(APP_CONFIG);

  private endpoint(path: string): string {
    return `${this.config.apiBaseUrl.replace(/\/$/, '')}${path}`;
  }

  getPaymentById(paymentId: number | string): Observable<Payment> {
    return this.http
      .get<unknown>(this.endpoint(`/payments/${encodeURIComponent(String(paymentId))}`))
      .pipe(map(normalizePayment));
  }

  getInvoicePayments(invoiceId: number | string): Observable<Payment[]> {
    return this.http
      .get<unknown>(
        this.endpoint(`/invoices/${encodeURIComponent(String(invoiceId))}/payments`),
      )
      .pipe(map(normalizePaymentList));
  }

  createPayment(
    invoiceId: number | string,
    payload: CreatePaymentPayload,
  ): Observable<Payment> {
    const body: CreatePaymentPayload = {
      amount: payload.amount,
      currency: payload.currency,
      idempotency_key: payload.idempotency_key,
      ...(payload.payment_reference ? { payment_reference: payload.payment_reference } : {}),
    };
    return this.http
      .post<unknown>(
        this.endpoint(`/invoices/${encodeURIComponent(String(invoiceId))}/payments`),
        body,
      )
      .pipe(map(normalizePayment));
  }

  updatePaymentStatus(
    paymentId: number | string,
    payload: UpdatePaymentStatusPayload,
  ): Observable<Payment> {
    const body: UpdatePaymentStatusPayload = {
      status: payload.status,
      ...(payload.payment_reference !== undefined
        ? { payment_reference: payload.payment_reference }
        : {}),
      ...(payload.failure_reason !== undefined
        ? { failure_reason: payload.failure_reason }
        : {}),
    };
    return this.http
      .patch<unknown>(
        this.endpoint(`/payments/${encodeURIComponent(String(paymentId))}/status`),
        body,
      )
      .pipe(map(normalizePayment));
  }
}
