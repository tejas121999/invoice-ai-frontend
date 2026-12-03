import { provideHttpClient, withInterceptors } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { firstValueFrom } from 'rxjs';
import { vi } from 'vitest';
import { AuthService } from '../auth/services/auth.service';
import { APP_CONFIG } from '../core/config/app-config';
import { apiPrefixInterceptor } from '../core/interceptors/api-prefix.interceptor';
import { authInterceptor } from '../core/interceptors/auth.interceptor';
import { PaymentApiService } from './payment-api.service';

const payment = {
  id: 8, invoiceId: 42, amount: '250.00', currency: 'USD', idempotencyKey: 'key',
  paymentReference: null, createdBy: 3, paymentDate: '2026-01-01', voidedAt: null,
  voidedBy: null, voidReason: null, createdAt: '2026-01-01T10:00:00', updatedAt: '2026-01-01T10:00:00',
};

describe('PaymentApiService', () => {
  const auth = { getAccessToken: vi.fn((): string | null => null), logout: vi.fn() };
  let http: HttpTestingController;
  let service: PaymentApiService;

  beforeEach(() => {
    auth.getAccessToken.mockReset();
    auth.logout.mockReset();
    TestBed.configureTestingModule({
      providers: [
        provideHttpClient(withInterceptors([apiPrefixInterceptor, authInterceptor])),
        provideHttpClientTesting(),
        { provide: APP_CONFIG, useValue: { apiBaseUrl: '/api', appName: 'Invoice AI' } },
        { provide: AuthService, useValue: auth },
      ],
    });
    http = TestBed.inject(HttpTestingController);
    service = TestBed.inject(PaymentApiService);
  });
  afterEach(() => http.verify());

  it('uses the existing authentication interceptor for details and history', async () => {
    auth.getAccessToken.mockReturnValue('test-token');
    const details = firstValueFrom(service.getPaymentById(8));
    const req = http.expectOne('/api/payments/8');
    expect(req.request.method).toBe('GET');
    expect(req.request.headers.get('Authorization')).toBe('Bearer test-token');
    req.flush(payment);
    expect(await details).toEqual(payment);
    const history = firstValueFrom(service.getInvoicePayments(42));
    http.expectOne('/api/invoices/42/payments').flush([payment, { ...payment, id: 9, voidedAt: '2026-01-02' }]);
    expect((await history).map((p) => p.id)).toEqual([8, 9]);
  });

  it('posts the actual create contract and preserves warnings and allocation', async () => {
    const payload = { amount: '250.00', currency: 'USD', payment_date: '2026-01-01',
      idempotency_key: 'key', confirm_overpayment: false };
    const result = firstValueFrom(service.createPayment(42, payload));
    const req = http.expectOne('/api/invoices/42/payments');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual(payload);
    const response = { payment, allocation: { id: 19, paymentId: 8 }, duplicate_warnings: [],
      overpayment_warning: null, invoice_summary: {} };
    req.flush(response);
    expect(await result).toEqual(response);
  });

  it('posts a void reason and returns the voided record', async () => {
    const result = firstValueFrom(service.voidPayment(8, 'Wrong invoice'));
    const req = http.expectOne('/api/payments/8/void');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toEqual({ reason: 'Wrong invoice' });
    req.flush({ ...payment, voidedAt: '2026-01-02', voidReason: 'Wrong invoice' });
    expect((await result).voidReason).toBe('Wrong invoice');
  });

  it('posts allocation IDs and propagates an unauthenticated response', async () => {
    const result = firstValueFrom(service.predictDuplicate(19, 20));
    const req = http.expectOne('/api/predictions/duplicate-payment');
    expect(req.request.body).toEqual({ first_allocation_id: 19, second_allocation_id: 20 });
    expect(req.request.headers.has('Authorization')).toBe(false);
    req.flush({ detail: 'Not authenticated' }, { status: 401, statusText: 'Unauthorized' });
    await expect(result).rejects.toMatchObject({ status: 401 });
    expect(auth.logout).toHaveBeenCalledOnce();
  });

  it('posts an empty-body dashboard duplicate check through the configured API URL', async () => {
    auth.getAccessToken.mockReturnValue('test-token');
    const result = firstValueFrom(service.runDuplicateCheck());
    const req = http.expectOne('/api/predictions/duplicate-payment/check');
    expect(req.request.method).toBe('POST');
    expect(req.request.body).toBeNull();
    expect(req.request.headers.get('Authorization')).toBe('Bearer test-token');
    const response = {
      evaluated_at: '2026-12-03T10:00:00Z',
      complete: true,
      eligible_payments: 2,
      evaluated_payment_pairs: 1,
      potential_duplicate_pairs: 1,
      probability_warning: 'Preliminary estimates.',
      pairs: [],
    };
    req.flush(response);
    expect(await result).toEqual(response);
  });
});
