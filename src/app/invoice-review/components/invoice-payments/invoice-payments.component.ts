import { DatePipe, KeyValuePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { ChangeDetectionStrategy, Component, DestroyRef, OnChanges, inject, input, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ToastrService } from 'ngx-toastr';
import { finalize } from 'rxjs';
import { ErrorHandlingService } from '../../../core/services/error-handling.service';
import { InvoiceApiService } from '../../../services/invoice-api.service';
import {
  CreatePaymentPayload, CreatePaymentResponse, DecimalValue, DuplicatePrediction,
  DuplicateWarning, Payment, PaymentApiService,
} from '../../../services/payment-api.service';

interface InvoicePaymentSummary {
  totalPaid: DecimalValue;
  remainingAmount: DecimalValue;
  overpaidAmount: DecimalValue;
  paymentStatus: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function today(): string {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

function validPaymentDate(value: unknown): boolean {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value > today()) return false;
  const parsed = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

function newKey(): string {
  return globalThis.crypto?.randomUUID?.() ?? `payment-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

interface ConfirmationWarning {
  message: string;
  proposed_payment_amount: DecimalValue;
  projected_total_paid_amount: DecimalValue;
  projected_overpaid_amount: DecimalValue;
  duplicate_warnings: DuplicateWarning[];
}

function isDuplicateWarning(value: unknown): value is DuplicateWarning {
  return isRecord(value) && typeof value['payment_id'] === 'number' && typeof value['message'] === 'string' &&
    (value['reason'] === 'EXACT_PAYMENT_REFERENCE' || value['reason'] === 'EXACT_AMOUNT_CURRENCY_DATE');
}

function isDecimal(value: unknown): value is DecimalValue {
  return typeof value === 'string' || typeof value === 'number';
}

function overpaymentDetail(error: unknown): ConfirmationWarning | null {
  if (!(error instanceof HttpErrorResponse) || error.status !== 409 || !isRecord(error.error)) {
    return null;
  }
  const detail = error.error['detail'];
  if (!isRecord(detail) || detail['code'] !== 'OVERPAYMENT_CONFIRMATION_REQUIRED' ||
      typeof detail['message'] !== 'string' || !Array.isArray(detail['duplicate_warnings']) ||
      !isDecimal(detail['proposed_payment_amount']) || !isDecimal(detail['projected_total_paid_amount']) ||
      !isDecimal(detail['projected_overpaid_amount']) || !detail['duplicate_warnings'].every(isDuplicateWarning)) {
    return null;
  }
  return {
    message: detail['message'],
    proposed_payment_amount: detail['proposed_payment_amount'],
    projected_total_paid_amount: detail['projected_total_paid_amount'],
    projected_overpaid_amount: detail['projected_overpaid_amount'],
    duplicate_warnings: detail['duplicate_warnings'].filter(isDuplicateWarning),
  };
}

@Component({
  selector: 'app-invoice-payments',
  standalone: true,
  imports: [DatePipe, KeyValuePipe, ReactiveFormsModule],
  templateUrl: './invoice-payments.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InvoicePaymentsComponent implements OnChanges {
  readonly invoiceId = input.required<string>();
  readonly invoiceCurrency = input<string | null>(null);

  private readonly fb = inject(NonNullableFormBuilder);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly invoiceApi = inject(InvoiceApiService);
  private readonly errors = inject(ErrorHandlingService);
  private readonly toastr = inject(ToastrService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly payments = signal<Payment[]>([]);
  protected readonly paymentsLoading = signal(true);
  protected readonly paymentsError = signal<string | null>(null);
  protected readonly summary = signal<InvoicePaymentSummary | null>(null);
  protected readonly summaryError = signal<string | null>(null);
  protected readonly creating = signal(false);
  protected readonly voiding = signal(false);
  protected readonly voidTarget = signal<Payment | null>(null);
  protected readonly detail = signal<Payment | null>(null);
  protected readonly detailLoading = signal(false);
  protected readonly detailError = signal<string | null>(null);
  protected readonly createResult = signal<CreatePaymentResponse | null>(null);
  protected readonly confirmation = signal<ConfirmationWarning | null>(null);
  protected readonly retryAvailable = signal(false);
  protected readonly predicting = signal(false);
  protected readonly prediction = signal<DuplicatePrediction | null>(null);
  protected readonly predictionError = signal<string | null>(null);
  protected get today(): string { return today(); }

  protected readonly paymentForm = this.fb.group({
    amount: this.fb.control('', [Validators.required, Validators.pattern(/^(?=.*[1-9])\d{1,12}(\.\d{1,2})?$/)]),
    currency: this.fb.control('', [Validators.required, Validators.maxLength(8)]),
    paymentDate: this.fb.control('', [Validators.required, (control) =>
      validPaymentDate(control.value) ? null : { invalidDate: true }]),
    paymentReference: this.fb.control('', [Validators.maxLength(128)]),
  });
  protected readonly voidReason = this.fb.control('', [
    Validators.required, Validators.maxLength(500),
    (control) => control.value.trim() ? null : { blank: true },
  ]);
  protected readonly predictionForm = this.fb.group({
    first: this.fb.control('', [Validators.required, Validators.pattern(/^[1-9]\d*$/)]),
    second: this.fb.control('', [Validators.required, Validators.pattern(/^[1-9]\d*$/)]),
  });
  private attempt: { fingerprint: string; key: string } | null = null;
  private pendingConfirmation: { invoiceId: string; payload: CreatePaymentPayload } | null = null;
  private currentInvoiceId = '';
  private refreshVersion = 0;

  ngOnChanges(): void {
    const invoiceId = this.invoiceId().trim();
    this.paymentForm.controls.currency.setValue(this.invoiceCurrency()?.trim().toUpperCase() ?? '');
    if (invoiceId && invoiceId !== this.currentInvoiceId) {
      this.currentInvoiceId = invoiceId;
      this.attempt = null;
      this.retryAvailable.set(false);
      this.pendingConfirmation = null;
      this.confirmation.set(null);
      this.createResult.set(null);
      this.detail.set(null);
      this.voidTarget.set(null);
      this.prediction.set(null);
      this.predictionError.set(null);
      this.refreshData(invoiceId);
    }
  }

  protected submitPayment(): void {
    this.paymentForm.markAllAsTouched();
    if (this.paymentForm.invalid || this.creating() || this.voiding() || this.confirmation()) return;
    const value = this.paymentForm.getRawValue();
    const request = {
      amount: String(value.amount).trim(),
      currency: value.currency.trim().toUpperCase(),
      payment_date: value.paymentDate,
      ...(value.paymentReference.trim() ? { payment_reference: value.paymentReference.trim() } : {}),
    };
    const fingerprint = JSON.stringify({ invoiceId: this.invoiceId(), ...request });
    if (!this.attempt || this.attempt.fingerprint !== fingerprint) {
      this.attempt = { fingerprint, key: newKey() };
    }
    this.sendPayment(this.invoiceId(), { ...request, idempotency_key: this.attempt.key, confirm_overpayment: false });
  }

  protected confirmOverpayment(): void {
    if (!this.pendingConfirmation || this.creating()) return;
    const { invoiceId, payload } = this.pendingConfirmation;
    this.sendPayment(invoiceId, { ...payload, confirm_overpayment: true });
  }

  protected cancelOverpayment(): void {
    this.pendingConfirmation = null;
    this.confirmation.set(null);
  }

  protected startNewAttempt(): void {
    this.attempt = null;
    this.retryAvailable.set(false);
  }

  private sendPayment(invoiceId: string, payload: CreatePaymentPayload): void {
    this.creating.set(true);
    this.paymentApi.createPayment(invoiceId, payload).pipe(
      takeUntilDestroyed(this.destroyRef), finalize(() => this.creating.set(false)),
    ).subscribe({
      next: (result) => {
        this.attempt = null;
        this.retryAvailable.set(false);
        this.cancelOverpayment();
        if (invoiceId !== this.currentInvoiceId) return;
        this.createResult.set(result);
        this.paymentForm.reset({ amount: '', currency: this.invoiceCurrency()?.trim().toUpperCase() ?? '', paymentDate: '', paymentReference: '' });
        this.toastr.success('Payment recorded.', 'Payment');
        this.refreshData(invoiceId);
      },
      error: (error: unknown) => {
        const detail = overpaymentDetail(error);
        if (detail && invoiceId === this.currentInvoiceId) {
          this.pendingConfirmation = { invoiceId, payload };
          this.confirmation.set(detail);
        } else {
          this.retryAvailable.set(true);
          this.toastr.error(this.errorMessage(error), 'Payment creation failed');
        }
      },
    });
  }

  protected beginVoid(payment: Payment): void {
    if (payment.voidedAt || this.voiding() || this.creating() || this.confirmation()) return;
    this.voidReason.reset('');
    this.voidTarget.set(payment);
  }

  protected cancelVoid(): void {
    if (!this.voiding()) this.voidTarget.set(null);
  }

  protected confirmVoid(): void {
    this.voidReason.markAsTouched();
    const payment = this.voidTarget();
    if (!payment || payment.voidedAt || this.voidReason.invalid || this.voiding() || this.creating()) return;
    const invoiceId = this.currentInvoiceId;
    this.voiding.set(true);
    this.paymentApi.voidPayment(payment.id, this.voidReason.value.trim()).pipe(
      takeUntilDestroyed(this.destroyRef), finalize(() => this.voiding.set(false)),
    ).subscribe({
      next: (result) => {
        if (invoiceId !== this.currentInvoiceId) return;
        this.voidTarget.set(null);
        this.detail.set(result);
        this.toastr.success('Payment voided.', 'Payment');
        this.refreshData(invoiceId);
      },
      error: (error: unknown) => this.toastr.error(this.errorMessage(error), 'Void failed'),
    });
  }

  protected loadDetail(payment: Payment): void {
    if (this.detailLoading()) return;
    const invoiceId = this.currentInvoiceId;
    this.detailLoading.set(true);
    this.detail.set(null);
    this.detailError.set(null);
    this.paymentApi.getPaymentById(payment.id).pipe(
      takeUntilDestroyed(this.destroyRef), finalize(() => this.detailLoading.set(false)),
    ).subscribe({
      next: (result) => { if (invoiceId === this.currentInvoiceId) this.detail.set(result); },
      error: (error: unknown) => { if (invoiceId === this.currentInvoiceId) this.detailError.set(this.errorMessage(error)); },
    });
  }

  protected predict(): void {
    this.predictionForm.markAllAsTouched();
    this.prediction.set(null);
    this.predictionError.set(null);
    if (this.predictionForm.invalid || this.predicting()) return;
    const { first, second } = this.predictionForm.getRawValue();
    const firstId = Number(first);
    const secondId = Number(second);
    if (!Number.isSafeInteger(firstId) || !Number.isSafeInteger(secondId)) {
      this.predictionError.set('Allocation IDs must be positive safe integers.');
      return;
    }
    if (firstId === secondId) {
      this.predictionError.set('Allocation IDs must be different.');
      return;
    }
    const invoiceId = this.currentInvoiceId;
    this.predicting.set(true);
    this.paymentApi.predictDuplicate(firstId, secondId).pipe(
      takeUntilDestroyed(this.destroyRef), finalize(() => this.predicting.set(false)),
    ).subscribe({
      next: (result) => { if (invoiceId === this.currentInvoiceId) this.prediction.set(result); },
      error: (error: unknown) => { if (invoiceId === this.currentInvoiceId) this.predictionError.set(this.errorMessage(error)); },
    });
  }

  private refreshData(invoiceId: string): void {
    const version = ++this.refreshVersion;
    this.paymentsLoading.set(true);
    this.paymentsError.set(null);
    this.paymentApi.getInvoicePayments(invoiceId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (payments) => {
        if (invoiceId !== this.currentInvoiceId || version !== this.refreshVersion) return;
        this.payments.set(payments);
        this.paymentsLoading.set(false);
      },
      error: (error: unknown) => {
        if (invoiceId !== this.currentInvoiceId || version !== this.refreshVersion) return;
        this.payments.set([]);
        this.paymentsError.set(this.errorMessage(error));
        this.paymentsLoading.set(false);
      },
    });
    this.summary.set(null);
    this.summaryError.set(null);
    this.invoiceApi.getInvoice(invoiceId).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (invoice) => {
        if (invoiceId !== this.currentInvoiceId || version !== this.refreshVersion) return;
        const summary = invoice['paymentSummary'];
        if (isRecord(summary) &&
          (typeof summary['totalPaid'] === 'string' || typeof summary['totalPaid'] === 'number') &&
          (typeof summary['remainingAmount'] === 'string' || typeof summary['remainingAmount'] === 'number') &&
          (typeof summary['overpaidAmount'] === 'string' || typeof summary['overpaidAmount'] === 'number') &&
          typeof summary['paymentStatus'] === 'string') {
          this.summary.set({ totalPaid: summary['totalPaid'], remainingAmount: summary['remainingAmount'],
            overpaidAmount: summary['overpaidAmount'], paymentStatus: summary['paymentStatus'] });
        } else {
          this.summaryError.set(typeof invoice['paymentSummaryUnavailableReason'] === 'string'
            ? invoice['paymentSummaryUnavailableReason'] : 'Invoice payment summary is unavailable.');
        }
      },
      error: (error: unknown) => { if (invoiceId === this.currentInvoiceId && version === this.refreshVersion) this.summaryError.set(this.errorMessage(error)); },
    });
  }

  private errorMessage(error: unknown): string {
    if (error instanceof HttpErrorResponse && error.status === 401) return 'Your session has expired. Please sign in again.';
    if (error instanceof HttpErrorResponse && [400, 404, 409, 422].includes(error.status) && isRecord(error.error)) {
      const detail = error.error['detail'];
      if (typeof detail === 'string' && detail.trim()) return detail;
      if (Array.isArray(detail)) {
        const messages = detail.filter(isRecord).map((item) => item['msg']).filter((msg): msg is string => typeof msg === 'string');
        if (messages.length) return messages.join(' ');
      }
      if (isRecord(detail)) {
        const messages: string[] = [];
        if (typeof detail['message'] === 'string') messages.push(detail['message']);
        if (Array.isArray(detail['errors'])) {
          for (const item of detail['errors']) {
            if (typeof item === 'string') messages.push(item);
            else if (isRecord(item) && typeof item['message'] === 'string') {
              messages.push(typeof item['allocation_id'] === 'number'
                ? `Allocation #${item['allocation_id']}: ${item['message']}` : item['message']);
            }
          }
        }
        if (Array.isArray(detail['missing_allocation_ids']) && detail['missing_allocation_ids'].every((id: unknown) => typeof id === 'number')) {
          messages.push(`Missing allocation IDs: ${detail['missing_allocation_ids'].join(', ')}.`);
        }
        if (messages.length) return messages.join(' ');
      }
    }
    return this.errors.getErrorMessage(error, { notFoundMessage: 'The requested invoice, payment, or allocation was not found.' });
  }
}
