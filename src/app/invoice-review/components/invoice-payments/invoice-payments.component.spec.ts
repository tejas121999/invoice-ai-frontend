import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { ToastrService } from 'ngx-toastr';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { InvoiceApiService } from '../../../services/invoice-api.service';
import {
  CreatePaymentPayload,
  Payment,
  PaymentApiService,
  UpdatePaymentStatusPayload,
} from '../../../services/payment-api.service';
import { InvoicePaymentsComponent } from './invoice-payments.component';

function makePayment(status: Payment['status'] = 'pending'): Payment {
  return {
    id: 8,
    invoiceId: 42,
    amount: '250.00',
    currency: 'USD',
    status,
    idempotencyKey: 'payment-key',
    paymentReference: 'BANK-001',
    failureReason: status === 'failed' ? 'Declined' : null,
    createdBy: 3,
    attemptedAt: '2026-11-29T10:00:00Z',
    statusUpdatedAt: '2026-11-29T10:00:00Z',
    successfulAt: status === 'successful' ? '2026-11-29T10:05:00Z' : null,
    createdAt: '2026-11-29T10:00:00Z',
    updatedAt: '2026-11-29T10:00:00Z',
  };
}

describe('InvoicePaymentsComponent', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<InvoicePaymentsComponent>>;
  let paymentApi: {
    getInvoicePayments: ReturnType<typeof vi.fn>;
    createPayment: ReturnType<typeof vi.fn>;
    updatePaymentStatus: ReturnType<typeof vi.fn>;
  };
  let invoiceApi: { getInvoice: ReturnType<typeof vi.fn> };
  let toastr: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    paymentApi = {
      getInvoicePayments: vi.fn(() => of([makePayment()])),
      createPayment: vi.fn((_id: number | string, _payload: CreatePaymentPayload) =>
        of(makePayment()),
      ),
      updatePaymentStatus: vi.fn(
        (_id: number | string, _payload: UpdatePaymentStatusPayload) => of(makePayment()),
      ),
    };
    invoiceApi = {
      getInvoice: vi.fn(() =>
        of({ paid_amount: '250.00', payment_status: 'partially_paid', last_payment_at: null }),
      ),
    };
    toastr = { success: vi.fn(), error: vi.fn() };
    TestBed.configureTestingModule({
      imports: [InvoicePaymentsComponent],
      providers: [
        { provide: PaymentApiService, useValue: paymentApi },
        { provide: InvoiceApiService, useValue: invoiceApi },
        { provide: ToastrService, useValue: toastr },
      ],
    });
    fixture = TestBed.createComponent(InvoicePaymentsComponent);
    fixture.componentRef.setInput('invoiceId', '42');
    fixture.componentRef.setInput('invoiceCurrency', 'USD');
    fixture.detectChanges();
  });

  it('populates payment currency from the invoice detail currency', () => {
    const instance = fixture.componentInstance as unknown as {
      paymentForm: { controls: { currency: { value: string } } };
    };
    expect(instance.paymentForm.controls.currency.value).toBe('USD');
    expect(instance.paymentForm.controls.currency.value).not.toBe('INR');
  });

  it('loads payment history and the backend invoice payment summary', () => {
    expect(paymentApi.getInvoicePayments).toHaveBeenCalledWith('42');
    expect(invoiceApi.getInvoice).toHaveBeenCalledWith('42');
    expect(fixture.nativeElement.textContent).toContain('250.00 USD');
    expect(fixture.nativeElement.textContent).toContain('Paid amount');
    expect(fixture.nativeElement.textContent).toContain('partially_paid');
  });

  it('creates a payment with a generated idempotency key and refreshes history and summary', () => {
    const instance = fixture.componentInstance as unknown as {
      paymentForm: {
        setValue(value: { amount: string; currency: string; paymentReference: string }): void;
      };
      submitPayment(): void;
    };
    instance.paymentForm.setValue({
      amount: '125.50',
      currency: 'usd',
      paymentReference: 'REF-2',
    });
    instance.submitPayment();

    expect(paymentApi.createPayment).toHaveBeenCalledOnce();
    const [invoiceId, payload] = paymentApi.createPayment.mock.calls[0] as [
      string,
      CreatePaymentPayload,
    ];
    expect(invoiceId).toBe('42');
    expect(payload).toMatchObject({
      amount: '125.50',
      currency: 'USD',
      payment_reference: 'REF-2',
    });
    expect(payload.idempotency_key).toMatch(/^payment-/);
    expect(payload).not.toHaveProperty('createdBy');
    expect(payload).not.toHaveProperty('invoiceId');
    expect(paymentApi.getInvoicePayments).toHaveBeenCalledTimes(2);
    expect(invoiceApi.getInvoice).toHaveBeenCalledTimes(2);
    expect(toastr.success).toHaveBeenCalledWith('Payment attempt created successfully.', 'Payment');
  });

  it('prevents submission when payment currency does not match the invoice', () => {
    const instance = fixture.componentInstance as unknown as {
      paymentForm: {
        setValue(value: { amount: string; currency: string; paymentReference: string }): void;
      };
      submitPayment(): void;
    };
    instance.paymentForm.setValue({ amount: '100', currency: 'EUR', paymentReference: '' });
    instance.submitPayment();

    expect(paymentApi.createPayment).not.toHaveBeenCalled();
  });

  it('rejects a non-positive amount before making an API request', () => {
    const instance = fixture.componentInstance as unknown as {
      paymentForm: {
        setValue(value: { amount: string; currency: string; paymentReference: string }): void;
      };
      submitPayment(): void;
    };
    instance.paymentForm.setValue({ amount: '0', currency: 'USD', paymentReference: '' });
    instance.submitPayment();

    expect(paymentApi.createPayment).not.toHaveBeenCalled();
  });

  it('prevents a duplicate create request while the first submission is pending', () => {
    const pendingRequest = new Subject<Payment>();
    paymentApi.createPayment.mockReturnValue(pendingRequest);
    const instance = fixture.componentInstance as unknown as {
      paymentForm: {
        setValue(value: { amount: string; currency: string; paymentReference: string }): void;
      };
      submitPayment(): void;
    };
    instance.paymentForm.setValue({ amount: '100', currency: 'USD', paymentReference: '' });
    instance.submitPayment();
    instance.submitPayment();

    expect(paymentApi.createPayment).toHaveBeenCalledOnce();
    pendingRequest.next(makePayment());
    pendingRequest.complete();
  });

  it('reuses the idempotency key when retrying the same failed request', () => {
    paymentApi.createPayment
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 0 })))
      .mockReturnValueOnce(of(makePayment()));
    const instance = fixture.componentInstance as unknown as {
      paymentForm: {
        setValue(value: { amount: string; currency: string; paymentReference: string }): void;
      };
      submitPayment(): void;
    };
    instance.paymentForm.setValue({ amount: '100.00', currency: 'USD', paymentReference: 'R-1' });
    instance.submitPayment();
    const firstPayload = paymentApi.createPayment.mock.calls[0]?.[1] as CreatePaymentPayload;
    instance.submitPayment();
    const retryPayload = paymentApi.createPayment.mock.calls[1]?.[1] as CreatePaymentPayload;

    expect(retryPayload.idempotency_key).toBe(firstPayload.idempotency_key);
  });

  it('generates a new idempotency key when explicitly starting a new attempt', () => {
    paymentApi.createPayment
      .mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 0 })))
      .mockReturnValueOnce(of(makePayment()));
    const instance = fixture.componentInstance as unknown as {
      paymentForm: {
        setValue(value: { amount: string; currency: string; paymentReference: string }): void;
      };
      submitPayment(): void;
      startNewPaymentAttempt(): void;
    };
    instance.paymentForm.setValue({ amount: '100.00', currency: 'USD', paymentReference: 'R-1' });
    instance.submitPayment();
    const firstKey = (paymentApi.createPayment.mock.calls[0]?.[1] as CreatePaymentPayload)
      .idempotency_key;
    instance.startNewPaymentAttempt();
    instance.submitPayment();
    const nextKey = (paymentApi.createPayment.mock.calls[1]?.[1] as CreatePaymentPayload)
      .idempotency_key;

    expect(nextKey).not.toBe(firstKey);
  });

  it('updates a pending payment to successful and refreshes payment data', () => {
    const instance = fixture.componentInstance as unknown as {
      markSuccessful(payment: Payment): void;
    };
    instance.markSuccessful(makePayment('pending'));

    expect(paymentApi.updatePaymentStatus).toHaveBeenCalledWith(8, {
      status: 'successful',
      payment_reference: 'BANK-001',
      failure_reason: null,
    });
    expect(paymentApi.getInvoicePayments).toHaveBeenCalledTimes(2);
    expect(invoiceApi.getInvoice).toHaveBeenCalledTimes(2);
    expect(toastr.success).toHaveBeenCalledWith('Payment status updated successfully.', 'Payment');
  });

  it('updates a pending payment to failed with an optional failure reason', () => {
    const instance = fixture.componentInstance as unknown as {
      beginFailure(payment: Payment): void;
      markFailed(payment: Payment): void;
      failureReasonControl: { setValue(value: string): void };
    };
    const payment = makePayment('pending');
    instance.beginFailure(payment);
    instance.failureReasonControl.setValue('Bank declined');
    instance.markFailed(payment);

    expect(paymentApi.updatePaymentStatus).toHaveBeenCalledWith(8, {
      status: 'failed',
      payment_reference: 'BANK-001',
      failure_reason: 'Bank declined',
    });
    expect(invoiceApi.getInvoice).toHaveBeenCalledTimes(2);
  });

  it('does not request status changes for terminal payments', () => {
    const instance = fixture.componentInstance as unknown as {
      payments: { set(value: Payment[]): void };
      markSuccessful(payment: Payment): void;
      beginFailure(payment: Payment): void;
      markFailed(payment: Payment): void;
    };
    const terminalPayments = [makePayment('successful'), makePayment('failed')];
    instance.payments.set(terminalPayments);
    fixture.detectChanges();
    for (const payment of terminalPayments) {
      instance.markSuccessful(payment);
      instance.beginFailure(payment);
      instance.markFailed(payment);
    }

    expect(paymentApi.updatePaymentStatus).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).not.toContain('Mark as Successful');
  });

  it('maps API conflicts to a safe user-facing error', () => {
    paymentApi.createPayment.mockReturnValue(
      throwError(() => new HttpErrorResponse({ status: 409, statusText: 'Conflict' })),
    );
    const instance = fixture.componentInstance as unknown as {
      paymentForm: {
        setValue(value: { amount: string; currency: string; paymentReference: string }): void;
      };
      submitPayment(): void;
    };
    instance.paymentForm.setValue({ amount: '100', currency: 'USD', paymentReference: '' });
    instance.submitPayment();

    expect(toastr.error).toHaveBeenCalledWith(
      'The payment conflicts with its current state. Refresh and try again.',
      'Payment creation failed',
    );
  });

  it('maps HTTP 400 payment validation errors to a safe user-friendly message', () => {
    paymentApi.createPayment.mockReturnValue(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 400,
            statusText: 'Bad Request',
            error: { detail: 'internal backend exception details' },
          }),
      ),
    );
    const instance = fixture.componentInstance as unknown as {
      paymentForm: {
        setValue(value: { amount: string; currency: string; paymentReference: string }): void;
      };
      submitPayment(): void;
    };
    instance.paymentForm.setValue({ amount: '100', currency: 'USD', paymentReference: '' });
    instance.submitPayment();

    expect(toastr.error).toHaveBeenCalledWith(
      'The payment details or status change are not valid for this invoice. Check the currency and payment state.',
      'Payment creation failed',
    );
  });

  it('maps validation errors without exposing backend response details', () => {
    paymentApi.createPayment.mockReturnValue(
      throwError(
        () =>
          new HttpErrorResponse({
            status: 422,
            statusText: 'Unprocessable Entity',
            error: { detail: 'internal backend validation details' },
          }),
      ),
    );
    const instance = fixture.componentInstance as unknown as {
      paymentForm: {
        setValue(value: { amount: string; currency: string; paymentReference: string }): void;
      };
      submitPayment(): void;
    };
    instance.paymentForm.setValue({ amount: '100', currency: 'USD', paymentReference: '' });
    instance.submitPayment();

    expect(toastr.error).toHaveBeenCalledWith(
      'Payment details are invalid. Check the amount and currency.',
      'Payment creation failed',
    );
  });
});
