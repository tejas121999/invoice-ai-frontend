import { provideHttpClient, withInterceptors } from '@angular/common/http';
import {
  HttpTestingController,
  provideHttpClientTesting,
} from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { vi } from 'vitest';
import { AuthService } from '../auth/services/auth.service';
import { APP_CONFIG } from '../core/config/app-config';
import { apiPrefixInterceptor } from '../core/interceptors/api-prefix.interceptor';
import { authInterceptor } from '../core/interceptors/auth.interceptor';
import { CreatePaymentPayload, PaymentApiService } from './payment-api.service';

const paymentResponse = {
  id: 8,
  invoice_id: 42,
  amount: '250.00',
  currency: 'INR',
  status: 'pending',
  idempotency_key: 'payment-key',
  payment_reference: null,
  failure_reason: null,
  created_by: 3,
  attempted_at: '2026-11-29T10:00:00Z',
  status_updated_at: '2026-11-29T10:00:00Z',
  successful_at: null,
  created_at: '2026-11-29T10:00:00Z',
  updated_at: '2026-11-29T10:00:00Z',
};

describe('PaymentApiService', () => {
  const config = { appName: 'Invoice AI', apiBaseUrl: 'http://localhost:8000/api' };
  const auth = {
    getAccessToken: vi.fn((): string | null => null),
    logout: vi.fn(),
  };

  beforeEach(() => {
    config.apiBaseUrl = 'http://localhost:8000/api';
    auth.getAccessToken.mockReset();
    auth.logout.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([apiPrefixInterceptor, authInterceptor])),
        provideHttpClientTesting(),
        { provide: APP_CONFIG, useValue: config },
        { provide: AuthService, useValue: auth },
      ],
    });
  });

  afterEach(() => TestBed.inject(HttpTestingController).verify());

  it('gets payment details by ID and normalizes snake_case fields', async () => {
    const result = firstValueFrom(TestBed.inject(PaymentApiService).getPaymentById(8));
    const request = TestBed.inject(HttpTestingController).expectOne(
      'http://localhost:8000/api/payments/8',
    );
    expect(request.request.method).toBe('GET');
    request.flush(paymentResponse);

    await expect(result).resolves.toMatchObject({
      id: 8,
      invoiceId: 42,
      idempotencyKey: 'payment-key',
      createdBy: 3,
      status: 'pending',
      paymentReference: null,
    });
  });

  it('supports the backend raw-array response for invoice payment history', async () => {
    const result = firstValueFrom(TestBed.inject(PaymentApiService).getInvoicePayments(42));
    const request = TestBed.inject(HttpTestingController).expectOne(
      'http://localhost:8000/api/invoices/42/payments',
    );
    expect(request.request.method).toBe('GET');
    request.flush([paymentResponse]);

    await expect(result).resolves.toHaveLength(1);
  });

  it('normalizes the backend camelCase payment response without widening schema types', async () => {
    const camelCaseResponse = {
      id: 8,
      invoiceId: 42,
      amount: '250.00',
      currency: 'INR',
      status: 'pending',
      idempotencyKey: 'payment-key',
      paymentReference: null,
      failureReason: null,
      createdBy: 3,
      attemptedAt: '2026-11-29T10:00:00Z',
      statusUpdatedAt: '2026-11-29T10:00:00Z',
      successfulAt: null,
      createdAt: '2026-11-29T10:00:00Z',
      updatedAt: '2026-11-29T10:00:00Z',
    };
    const result = firstValueFrom(TestBed.inject(PaymentApiService).getPaymentById(8));
    const request = TestBed.inject(HttpTestingController).expectOne(
      'http://localhost:8000/api/payments/8',
    );
    request.flush(camelCaseResponse);

    await expect(result).resolves.toEqual({
      ...camelCaseResponse,
      amount: '250.00',
    });
  });

  it('creates a payment with only the allowed request fields', async () => {
    const payload: CreatePaymentPayload = {
      amount: '250.00',
      currency: 'INR',
      idempotency_key: 'payment-001',
      payment_reference: 'BANK-001',
    };
    const result = firstValueFrom(TestBed.inject(PaymentApiService).createPayment(42, payload));
    const request = TestBed.inject(HttpTestingController).expectOne(
      'http://localhost:8000/api/invoices/42/payments',
    );

    expect(request.request.method).toBe('POST');
    expect(request.request.body).toEqual(payload);
    expect(request.request.body).not.toHaveProperty('createdBy');
    expect(request.request.body).not.toHaveProperty('invoiceId');
    request.flush(paymentResponse);
    await expect(result).resolves.toMatchObject({ id: 8 });
  });

  it('updates payment status with PATCH', async () => {
    const payload = {
      status: 'failed' as const,
      payment_reference: 'BANK-001',
      failure_reason: 'Bank rejected the transfer',
    };
    const result = firstValueFrom(
      TestBed.inject(PaymentApiService).updatePaymentStatus(8, payload),
    );
    const request = TestBed.inject(HttpTestingController).expectOne(
      'http://localhost:8000/api/payments/8/status',
    );

    expect(request.request.method).toBe('PATCH');
    expect(request.request.body).toEqual(payload);
    request.flush({ ...paymentResponse, status: 'failed', failure_reason: payload.failure_reason });
    await expect(result).resolves.toMatchObject({
      status: 'failed',
      failureReason: payload.failure_reason,
    });
  });

  it('propagates backend conflict errors', async () => {
    const result = firstValueFrom(TestBed.inject(PaymentApiService).getPaymentById(8));
    TestBed.inject(HttpTestingController)
      .expectOne('http://localhost:8000/api/payments/8')
      .flush({ detail: 'Conflict' }, { status: 409, statusText: 'Conflict' });

    await expect(result).rejects.toMatchObject({ status: 409 });
  });

  it('uses the existing JWT interceptor for payment requests', async () => {
    config.apiBaseUrl = '/api';
    auth.getAccessToken.mockReturnValue('jwt-token');
    const result = firstValueFrom(TestBed.inject(PaymentApiService).getPaymentById(8));
    const request = TestBed.inject(HttpTestingController).expectOne('/api/payments/8');

    expect(request.request.headers.get('Authorization')).toBe('Bearer jwt-token');
    request.flush(paymentResponse);
    await expect(result).resolves.toMatchObject({ id: 8 });
  });
});
