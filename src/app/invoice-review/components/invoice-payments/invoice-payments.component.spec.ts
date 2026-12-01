import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { FormControl, FormGroup } from '@angular/forms';
import { ToastrService } from 'ngx-toastr';
import { of, Subject, throwError } from 'rxjs';
import { vi } from 'vitest';
import { InvoiceApiService } from '../../../services/invoice-api.service';
import { CreatePaymentPayload, CreatePaymentResponse, Payment, PaymentApiService } from '../../../services/payment-api.service';
import { InvoicePaymentsComponent } from './invoice-payments.component';

const payment: Payment = {
  id: 8, invoiceId: 42, amount: '100.00', currency: 'USD', idempotencyKey: 'key',
  paymentReference: 'REF', createdBy: 3, paymentDate: '2026-01-01', voidedAt: null,
  voidedBy: null, voidReason: null, createdAt: '2026-01-01T10:00:00', updatedAt: '2026-01-01T10:00:00',
};
const voided: Payment = { ...payment, id: 9, voidedAt: '2026-01-02T10:00:00', voidedBy: 3, voidReason: 'Mistake' };
const created: CreatePaymentResponse = {
  payment, allocation: { id: 77, paymentId: 8, invoiceId: 42, allocatedAmount: '100.00',
    createdAt: payment.createdAt, updatedAt: payment.updatedAt },
  duplicate_warnings: [], overpayment_warning: null,
  invoice_summary: { invoice_total: '100', existing_active_paid_amount: '0',
    proposed_payment_amount: '100', projected_total_paid_amount: '100', projected_overpaid_amount: '0' },
};
const conflict = {
  code: 'OVERPAYMENT_CONFIRMATION_REQUIRED', message: 'Exceeds total.',
  invoice_total: '100', existing_active_paid_amount: '50', proposed_payment_amount: '100',
  projected_total_paid_amount: '150', projected_overpaid_amount: '50',
  duplicate_warnings: [{ payment_id: 7, reason: 'EXACT_PAYMENT_REFERENCE', message: 'Same reference.' }],
};

interface ComponentAccess {
  paymentForm: FormGroup<{
    amount: FormControl<string>; currency: FormControl<string>;
    paymentDate: FormControl<string>; paymentReference: FormControl<string>;
  }>;
  predictionForm: FormGroup<{ first: FormControl<string>; second: FormControl<string> }>;
  voidReason: FormControl<string>;
  submitPayment(): void;
  confirmOverpayment(): void;
  cancelOverpayment(): void;
  beginVoid(payment: Payment): void;
  confirmVoid(): void;
  loadDetail(payment: Payment): void;
  predict(): void;
}

describe('InvoicePaymentsComponent', () => {
  let fixture: ReturnType<typeof TestBed.createComponent<InvoicePaymentsComponent>>;
  let instance: ComponentAccess;
  let api: {
    getInvoicePayments: ReturnType<typeof vi.fn>;
    createPayment: ReturnType<typeof vi.fn>;
    voidPayment: ReturnType<typeof vi.fn>;
    getPaymentById: ReturnType<typeof vi.fn>;
    predictDuplicate: ReturnType<typeof vi.fn>;
  };
  let invoiceApi: { getInvoice: ReturnType<typeof vi.fn> };
  let toastr: { success: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    api = {
      getInvoicePayments: vi.fn(() => of([payment, voided])),
      createPayment: vi.fn((_id: string, _payload: CreatePaymentPayload) => of(created)),
      voidPayment: vi.fn(() => of(voided)),
      getPaymentById: vi.fn(() => of(payment)),
      predictDuplicate: vi.fn(),
    };
    invoiceApi = { getInvoice: vi.fn(() => of({ paymentSummary: {
      totalPaid: '100.00', remainingAmount: '50.00', overpaidAmount: '0.00', paymentStatus: 'partially_paid',
    } })) };
    toastr = { success: vi.fn(), error: vi.fn() };
    TestBed.configureTestingModule({
      imports: [InvoicePaymentsComponent],
      providers: [
        { provide: PaymentApiService, useValue: api },
        { provide: InvoiceApiService, useValue: invoiceApi },
        { provide: ToastrService, useValue: toastr },
      ],
    });
    fixture = TestBed.createComponent(InvoicePaymentsComponent);
    instance = fixture.componentInstance as unknown as ComponentAccess;
    fixture.componentRef.setInput('invoiceId', '42');
    fixture.componentRef.setInput('invoiceCurrency', 'USD');
    fixture.detectChanges();
  });

  function fill(amount = '100.00', date = '2026-01-01'): void {
    instance.paymentForm.setValue({ amount, currency: 'USD', paymentDate: date, paymentReference: 'REF' });
  }

  it('displays active and voided history and backend totals, and fetches details', () => {
    const text: string = fixture.nativeElement.textContent;
    expect(text).toContain('Payment #8');
    expect(text).toContain('Payment #9');
    expect(text).toContain('Voided');
    expect(text).toContain('Mistake');
    expect(text).toContain('100.00');
    expect(text).toContain('50.00');
    instance.loadDetail(payment);
    fixture.detectChanges();
    expect(api.getPaymentById).toHaveBeenCalledWith(8);
    expect(fixture.nativeElement.textContent).toContain('Payment #8 details');
  });

  it.each(['100.00', '25.00'])('records a full or partial amount %s and refreshes both views', (amount) => {
    fill(amount);
    instance.submitPayment();
    expect(api.createPayment).toHaveBeenCalledWith('42', expect.objectContaining({
      amount, currency: 'USD', payment_date: '2026-01-01', payment_reference: 'REF', confirm_overpayment: false,
    }));
    expect(api.getInvoicePayments).toHaveBeenCalledTimes(2);
    expect(invoiceApi.getInvoice).toHaveBeenCalledTimes(2);
    expect(toastr.success).toHaveBeenCalledWith('Payment recorded.', 'Payment');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Allocation ID: 77');
  });

  it('records multiple payments with distinct idempotency keys', () => {
    fill('25'); instance.submitPayment();
    fill('25'); instance.submitPayment();
    const keys = api.createPayment.mock.calls.map((call) => (call[1] as CreatePaymentPayload).idempotency_key);
    expect(keys).toHaveLength(2);
    expect(keys[0]).not.toBe(keys[1]);
  });

  it('displays backend duplicate warnings without blocking creation', () => {
    api.createPayment.mockReturnValue(of({ ...created, duplicate_warnings: conflict.duplicate_warnings }));
    fill(); instance.submitPayment(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Same reference.');
    expect(api.createPayment).toHaveBeenCalledOnce();
  });

  it('requests explicit overpayment confirmation using the same key and exposes duplicate warnings', () => {
    api.createPayment.mockReturnValueOnce(throwError(() => new HttpErrorResponse({ status: 409, error: { detail: conflict } })))
      .mockReturnValueOnce(of(created));
    fill(); instance.submitPayment(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Exceeds total.');
    expect(fixture.nativeElement.textContent).toContain('Same reference.');
    instance.confirmOverpayment();
    const first = api.createPayment.mock.calls[0][1] as CreatePaymentPayload;
    const second = api.createPayment.mock.calls[1][1] as CreatePaymentPayload;
    expect(second.idempotency_key).toBe(first.idempotency_key);
    expect(second.confirm_overpayment).toBe(true);
  });

  it('does not create an overpayment when confirmation is cancelled', () => {
    api.createPayment.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 409, error: { detail: conflict } })));
    fill(); instance.submitPayment(); instance.cancelOverpayment(); instance.confirmOverpayment();
    expect(api.createPayment).toHaveBeenCalledOnce();
  });

  it.each(['0', '-1', '1.234', '1000000000000'])('rejects invalid amount %s', (amount) => {
    fill(amount); instance.submitPayment();
    expect(api.createPayment).not.toHaveBeenCalled();
  });

  it('rejects future and invalid dates and surfaces backend validation errors', () => {
    fill('50', '9999-12-31'); instance.submitPayment();
    fill('50', '2026-02-31'); instance.submitPayment();
    expect(api.createPayment).not.toHaveBeenCalled();
    api.createPayment.mockReturnValue(throwError(() => new HttpErrorResponse({ status: 422, error: { detail: [{ msg: 'Invalid date' }] } })));
    fill('50'); instance.submitPayment();
    expect(toastr.error).toHaveBeenCalledWith('Invalid date', 'Payment creation failed');
  });

  it('prevents concurrent submissions and reuses the key after an uncertain failure', () => {
    const pending = new Subject<CreatePaymentResponse>();
    api.createPayment.mockReturnValueOnce(pending).mockReturnValueOnce(of(created));
    fill(); instance.submitPayment(); instance.submitPayment();
    expect(api.createPayment).toHaveBeenCalledOnce();
    pending.error(new HttpErrorResponse({ status: 0 }));
    instance.submitPayment();
    expect((api.createPayment.mock.calls[0][1] as CreatePaymentPayload).idempotency_key)
      .toBe((api.createPayment.mock.calls[1][1] as CreatePaymentPayload).idempotency_key);
  });

  it('requires a nonblank reason, voids an active payment and preserves history', () => {
    const newlyVoided = { ...payment, voidedAt: '2026-01-03T10:00:00', voidedBy: 3, voidReason: 'Mistake' };
    api.voidPayment.mockReturnValue(of(newlyVoided));
    api.getInvoicePayments.mockReturnValue(of([newlyVoided, voided]));
    instance.beginVoid(payment);
    instance.confirmVoid();
    instance.voidReason.setValue('   ');
    instance.confirmVoid();
    expect(api.voidPayment).not.toHaveBeenCalled();
    instance.voidReason.setValue(' Mistake ');
    instance.confirmVoid();
    expect(api.voidPayment).toHaveBeenCalledWith(8, 'Mistake');
    expect(api.getInvoicePayments).toHaveBeenCalledTimes(2);
    expect(invoiceApi.getInvoice).toHaveBeenCalledTimes(2);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Mistake');
    expect(fixture.nativeElement.textContent).toContain('Payment #8');
    expect(fixture.nativeElement.textContent).toContain('Payment #9');
    expect(fixture.nativeElement.textContent).not.toContain('Void payment');
    instance.beginVoid(voided); instance.confirmVoid();
    expect(api.voidPayment).toHaveBeenCalledOnce();
  });

  it('handles the void form submit without a browser navigation', () => {
    instance.beginVoid(payment);
    fixture.detectChanges();
    const form: HTMLFormElement = fixture.nativeElement.querySelector('form[role="dialog"]');
    const blankSubmit = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(blankSubmit);
    fixture.detectChanges();
    expect(blankSubmit.defaultPrevented).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Enter a reason');
    expect(api.voidPayment).not.toHaveBeenCalled();

    instance.voidReason.setValue('Incorrect payment');
    const validSubmit = new Event('submit', { bubbles: true, cancelable: true });
    form.dispatchEvent(validSubmit);
    expect(validSubmit.defaultPrevented).toBe(true);
    expect(api.voidPayment).toHaveBeenCalledWith(8, 'Incorrect payment');
  });

  it('shows backend repeated-void errors', () => {
    api.voidPayment.mockReturnValue(throwError(() => new HttpErrorResponse({
      status: 409, error: { detail: { code: 'PAYMENT_ALREADY_VOIDED', message: 'Payment has already been voided.' } },
    })));
    instance.beginVoid(payment); instance.voidReason.setValue('Mistake'); instance.confirmVoid();
    expect(toastr.error).toHaveBeenCalledWith('Payment has already been voided.', 'Void failed');
  });

  it.each([[77, 78], [77, 120]])('sends distinct allocation IDs %i and %i and renders both models', (first, second) => {
    const model = { model_name: 'Logistic Regression', predicted_class: 1, label: 'Duplicate',
      class_probability_estimates: { '0': 0.3, '1': 0.7 }, probability_warning: 'Preliminary estimates' };
    api.predictDuplicate.mockReturnValue(of({ first_allocation_id: first, second_allocation_id: second,
      features: { currencyMatch: true }, missing_feature_inputs: {},
      logistic_regression: model, random_forest: { ...model, model_name: 'Random Forest' } }));
    instance.predictionForm.setValue({ first: String(first), second: String(second) });
    instance.predict(); fixture.detectChanges();
    expect(api.predictDuplicate).toHaveBeenCalledWith(first, second);
    expect(fixture.nativeElement.textContent).toContain('Logistic Regression');
    expect(fixture.nativeElement.textContent).toContain('Random Forest');
    expect(fixture.nativeElement.textContent).toContain('0.7');
    expect(fixture.nativeElement.textContent).toContain('currencyMatch');
  });

  it('rejects missing and identical allocation IDs', () => {
    instance.predict();
    instance.predictionForm.setValue({ first: '77', second: '77' });
    instance.predict(); fixture.detectChanges();
    expect(api.predictDuplicate).not.toHaveBeenCalled();
    expect(fixture.nativeElement.textContent).toContain('Allocation IDs must be different.');
  });

  it.each([
    [400, { message: 'Pair not eligible.', errors: [{ allocation_id: 77, message: 'Only active payments are eligible.' }] }, 'Only active payments are eligible.'],
    [404, { message: 'Allocations not found.', missing_allocation_ids: [78] }, 'Missing allocation IDs: 78'],
  ])('displays allocation validation errors (%i)', (status, detail, expected) => {
    api.predictDuplicate.mockReturnValue(throwError(() => new HttpErrorResponse({ status, error: { detail } })));
    instance.predictionForm.setValue({ first: '77', second: '78' });
    instance.predict(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain(expected);
  });
});
