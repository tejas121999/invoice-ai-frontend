import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import {
  ChangeDetectionStrategy,
  Component,
  OnChanges,
  inject,
  input,
  signal,
} from '@angular/core';
import { NonNullableFormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { ToastrService } from 'ngx-toastr';
import { finalize } from 'rxjs';
import { InvoiceApiService } from '../../../services/invoice-api.service';
import {
  CreatePaymentPayload,
  Payment,
  PaymentApiService,
  UpdatePaymentStatusPayload,
} from '../../../services/payment-api.service';

interface InvoicePaymentSummary {
  readonly paidAmount: number | string | null;
  readonly paymentStatus: string | null;
  readonly lastPaymentAt: string | null;
}

function positiveAmountValidator(value: string): boolean {
  const amount = Number(value.trim());
  return Number.isFinite(amount) && amount > 0;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function invoiceSummary(raw: Record<string, unknown>): InvoicePaymentSummary | null {
  const data = record(raw['data']);
  const invoice = record(raw['invoice']);
  const source = record(data?.['invoice']) ?? invoice ?? data ?? raw;
  const paidAmount = source['paidAmount'] ?? source['paid_amount'];
  const paymentStatus = source['paymentStatus'] ?? source['payment_status'];
  const lastPaymentAt = source['lastPaymentAt'] ?? source['last_payment_at'];
  if (paidAmount === undefined && paymentStatus === undefined && lastPaymentAt === undefined) {
    return null;
  }
  return {
    paidAmount:
      typeof paidAmount === 'number' || typeof paidAmount === 'string' ? paidAmount : null,
    paymentStatus:
      paymentStatus === null || paymentStatus === undefined ? null : String(paymentStatus),
    lastPaymentAt:
      lastPaymentAt === null || lastPaymentAt === undefined ? null : String(lastPaymentAt),
  };
}

function makeIdempotencyKey(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  return uuid ? `payment-${uuid}` : `payment-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

@Component({
  selector: 'app-invoice-payments',
  standalone: true,
  imports: [DatePipe, ReactiveFormsModule],
  templateUrl: './invoice-payments.component.html',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class InvoicePaymentsComponent implements OnChanges {
  readonly invoiceId = input.required<string>();
  readonly invoiceCurrency = input<string | null>(null);

  private readonly fb = inject(NonNullableFormBuilder);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly invoiceApi = inject(InvoiceApiService);
  private readonly toastr = inject(ToastrService);

  protected readonly payments = signal<Payment[]>([]);
  protected readonly paymentsLoading = signal(true);
  protected readonly paymentsError = signal<string | null>(null);
  protected readonly summary = signal<InvoicePaymentSummary | null>(null);
  protected readonly summaryError = signal<string | null>(null);
  protected readonly isCreating = signal(false);
  protected readonly retryAvailable = signal(false);
  protected readonly updatingPaymentId = signal<number | string | null>(null);
  protected readonly failingPaymentId = signal<number | string | null>(null);

  protected readonly paymentForm = this.fb.group({
    amount: this.fb.control('', {
      validators: [
        Validators.required,
        (control) =>
          positiveAmountValidator(String(control.value ?? '')) ? null : { positive: true },
      ],
    }),
    currency: this.fb.control('', {
      validators: [
        Validators.required,
        Validators.pattern(/^[A-Za-z]{3}$/),
        (control) => {
          const expected = this.invoiceCurrency()?.trim().toUpperCase();
          if (!expected) {
            return { invoiceCurrencyUnavailable: true };
          }
          return String(control.value ?? '').trim().toUpperCase() === expected
            ? null
            : { currencyMismatch: true };
        },
      ],
    }),
    paymentReference: this.fb.control(''),
  });
  protected readonly failureReasonControl = this.fb.control('');
  private retryableAttempt: { readonly fingerprint: string; readonly key: string } | null = null;

  ngOnChanges(): void {
    const currency = this.invoiceCurrency()?.trim().toUpperCase() ?? '';
    this.paymentForm.controls.currency.setValue(currency);
    this.paymentForm.controls.currency.updateValueAndValidity();
    const invoiceId = this.invoiceId().trim();
    if (invoiceId) {
      this.refreshData(invoiceId);
    }
  }

  protected submitPayment(): void {
    this.paymentForm.markAllAsTouched();
    if (
      this.paymentForm.invalid ||
      this.isCreating() ||
      this.updatingPaymentId() !== null
    ) {
      return;
    }
    const invoiceId = this.invoiceId().trim();
    if (!invoiceId) {
      return;
    }

    const values = this.paymentForm.getRawValue();
    const request = {
      amount: values.amount.trim(),
      currency: values.currency.trim().toUpperCase(),
      ...(values.paymentReference.trim()
        ? { payment_reference: values.paymentReference.trim() }
        : {}),
    };
    const fingerprint = JSON.stringify(request);
    let attempt = this.retryableAttempt;
    if (!attempt || attempt.fingerprint !== fingerprint) {
      attempt = { fingerprint, key: makeIdempotencyKey() };
      this.retryableAttempt = attempt;
    }
    const payload: CreatePaymentPayload = {
      ...request,
      idempotency_key: attempt.key,
    };

    this.isCreating.set(true);
    this.paymentApi
      .createPayment(invoiceId, payload)
      .pipe(finalize(() => this.isCreating.set(false)))
      .subscribe({
        next: () => {
          this.retryableAttempt = null;
          this.retryAvailable.set(false);
          this.toastr.success('Payment attempt created successfully.', 'Payment');
          this.paymentForm.reset({
            amount: '',
            currency: this.invoiceCurrency()?.trim().toUpperCase() ?? '',
            paymentReference: '',
          });
          this.refreshData(invoiceId);
        },
        error: (error: unknown) => {
          this.retryAvailable.set(true);
          this.showRequestError(error, 'create');
        },
      });
  }

  protected startNewPaymentAttempt(): void {
    this.retryableAttempt = null;
    this.retryAvailable.set(false);
  }

  protected canUpdateStatus(payment: Payment): boolean {
    return payment.status === 'pending';
  }

  protected markSuccessful(payment: Payment): void {
    if (!this.canUpdateStatus(payment) || this.updatingPaymentId() !== null) {
      return;
    }
    this.updateStatus(payment, {
      status: 'successful',
      payment_reference: payment.paymentReference,
      failure_reason: null,
    });
  }

  protected beginFailure(payment: Payment): void {
    if (!this.canUpdateStatus(payment) || this.updatingPaymentId() !== null) {
      return;
    }
    this.failureReasonControl.reset('');
    this.failingPaymentId.set(payment.id);
  }

  protected cancelFailure(): void {
    this.failingPaymentId.set(null);
    this.failureReasonControl.reset('');
  }

  protected markFailed(payment: Payment): void {
    if (
      !this.canUpdateStatus(payment) ||
      this.failingPaymentId() !== payment.id ||
      this.updatingPaymentId() !== null
    ) {
      return;
    }
    const reason = this.failureReasonControl.value.trim();
    this.updateStatus(payment, {
      status: 'failed',
      payment_reference: payment.paymentReference,
      failure_reason: reason || null,
    });
  }

  private updateStatus(payment: Payment, payload: UpdatePaymentStatusPayload): void {
    const invoiceId = this.invoiceId().trim();
    this.updatingPaymentId.set(payment.id);
    this.paymentApi
      .updatePaymentStatus(payment.id, payload)
      .pipe(finalize(() => this.updatingPaymentId.set(null)))
      .subscribe({
        next: () => {
          this.toastr.success('Payment status updated successfully.', 'Payment');
          this.cancelFailure();
          this.refreshData(invoiceId);
        },
        error: (error: unknown) => this.showRequestError(error, 'update'),
      });
  }

  private refreshData(invoiceId: string): void {
    this.loadPayments(invoiceId);
    this.loadSummary(invoiceId);
  }

  private loadPayments(invoiceId: string): void {
    this.paymentsLoading.set(true);
    this.paymentsError.set(null);
    this.paymentApi
      .getInvoicePayments(invoiceId)
      .pipe(finalize(() => this.paymentsLoading.set(false)))
      .subscribe({
        next: (payments) => this.payments.set(payments),
        error: (error: unknown) => {
          this.paymentsError.set(this.requestErrorMessage(error));
          this.payments.set([]);
        },
      });
  }

  private loadSummary(invoiceId: string): void {
    this.summaryError.set(null);
    this.invoiceApi.getInvoice(invoiceId).subscribe({
      next: (invoice) => this.summary.set(invoiceSummary(invoice)),
      error: (error: unknown) => {
        this.summary.set(null);
        this.summaryError.set(this.requestErrorMessage(error));
      },
    });
  }

  private showRequestError(error: unknown, action: 'create' | 'update'): void {
    this.toastr.error(
      this.requestErrorMessage(error),
      action === 'create' ? 'Payment creation failed' : 'Payment update failed',
    );
  }

  private requestErrorMessage(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      if (error.status === 0) {
        return 'Cannot reach the server. Check that the API is running.';
      }
      if (error.status === 401) {
        return 'Your session has expired. Please sign in again.';
      }
      if (error.status === 404) {
        return 'The invoice or payment could not be found.';
      }
      if (error.status === 400) {
        return 'The payment details or status change are not valid for this invoice. Check the currency and payment state.';
      }
      if (error.status === 409) {
        return 'The payment conflicts with its current state. Refresh and try again.';
      }
      if (error.status === 422) {
        return 'Payment details are invalid. Check the amount and currency.';
      }
    }
    return 'The payment request could not be completed. Please try again.';
  }
}
