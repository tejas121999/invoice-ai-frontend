import { NgClass } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import {
  FormControl,
  FormGroup,
  NonNullableFormBuilder,
  ReactiveFormsModule,
  Validators,
} from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { ToastrService } from 'ngx-toastr';
import {
  catchError,
  distinctUntilChanged,
  filter,
  finalize,
  map,
  of,
  startWith,
  switchMap,
  tap,
} from 'rxjs';
import {
  InvoiceApiService,
  InvoiceResultResponse,
  type ReviewInvoicePayload,
} from '../../../services/invoice-api.service';
import {
  buildPreparedReviewPayload,
  computeChangedFields,
  dueDateNotBeforeInvoiceDateValidator,
  normalizeAmountForInput,
  normalizeDateForDateInput,
  optionalCurrencyCodeValidator,
  optionalNonNegativeAmountValidator,
  type InvoiceReviewFormValue,
  type PreparedReviewPayload,
  requiredNonNegativeAmountValidator,
} from './invoice-review-page.form-helpers';
import { ErrorHandlingService } from '../../../core/services/error-handling.service';
import { InvoicePaymentsComponent } from '../invoice-payments/invoice-payments.component';

export type {
  InvoiceReviewFormValue,
  PreparedReviewPayload,
} from './invoice-review-page.form-helpers';

type BaseFieldKey =
  | 'invoiceNumber'
  | 'vendorName'
  | 'invoiceDate'
  | 'dueDate'
  | 'subtotal'
  | 'taxAmount'
  | 'totalAmount'
  | 'currency';

const BASE_FIELDS: BaseFieldKey[] = [
  'invoiceNumber',
  'vendorName',
  'invoiceDate',
  'dueDate',
  'subtotal',
  'taxAmount',
  'totalAmount',
  'currency',
];

@Component({
  selector: 'app-invoice-review-page',
  standalone: true,
  imports: [NgClass, ReactiveFormsModule, InvoicePaymentsComponent],
  templateUrl: './invoice-review-page.component.html',
  styleUrl: './invoice-review-page.component.css',
})
export class InvoiceReviewPageComponent {
  private readonly route = inject(ActivatedRoute);
  private readonly fb = inject(NonNullableFormBuilder);
  private readonly invoiceApi = inject(InvoiceApiService);
  private readonly router = inject(Router);
  private readonly errorHandling = inject(ErrorHandlingService);
  private readonly toastr = inject(ToastrService);

  /** Base field order for template iteration. */
  protected readonly baseFieldKeys = BASE_FIELDS;

  protected readonly invoiceId = signal<string | null>(null);
  protected readonly invoiceCurrency = signal<string | null>(null);
  protected readonly loading = signal(true);
  protected readonly loadError = signal<string | null>(null);
  protected readonly result = signal<InvoiceResultResponse | null>(null);
  protected readonly dynamicFieldKeys = signal<string[]>([]);

  protected readonly isSubmitting = signal(false);
  protected readonly lastPreparedPayload = signal<PreparedReviewPayload | null>(null);

  /** Immutable snapshot of merged normalized values after API load (for T27 diff). */
  protected readonly originalMergedSnapshot = signal<Readonly<Record<string, string>> | null>(null);
  protected readonly changedFieldsMap = signal<Record<string, { from: string; to: string }>>({});
  protected readonly changedFieldCount = signal(0);

  protected readonly form = this.fb.group(
    {
      invoiceNumber: this.fb.control('', { validators: [Validators.required] }),
      vendorName: this.fb.control('', { validators: [Validators.required] }),
      invoiceDate: this.fb.control('', { validators: [Validators.required] }),
      dueDate: this.fb.control(''),
      subtotal: this.fb.control('', { validators: [optionalNonNegativeAmountValidator()] }),
      taxAmount: this.fb.control('', { validators: [optionalNonNegativeAmountValidator()] }),
      totalAmount: this.fb.control('', { validators: [requiredNonNegativeAmountValidator()] }),
      currency: this.fb.control('', { validators: [optionalCurrencyCodeValidator()] }),
    },
    { validators: [dueDateNotBeforeInvoiceDateValidator()] },
  );

  constructor() {
    this.form.valueChanges
      .pipe(startWith(null), takeUntilDestroyed())
      .subscribe(() => this.refreshChangeTracking());

    const paramRoute = this.route.parent ?? this.route;
    paramRoute.paramMap
      .pipe(
        takeUntilDestroyed(),
        map((p) => p.get('id')?.trim() ?? ''),
        distinctUntilChanged(),
        tap((rawId) => {
          this.result.set(null);
          this.invoiceCurrency.set(null);
          this.loadError.set(null);
          this.lastPreparedPayload.set(null);
          if (!rawId) {
            this.loading.set(false);
            this.invoiceId.set(null);
            this.loadError.set('Invalid invoice id in route.');
            return;
          }
          this.invoiceId.set(rawId);
          this.loading.set(true);
        }),
        filter((rawId) => !!rawId),
        switchMap((rawId) => {
          this.resetFormState();
          return this.invoiceApi.getInvoiceResult(rawId).pipe(
            catchError((err: unknown) => {
              const message = this.errorMessage(err);
              this.loadError.set(message);
              this.toastr.error(message, 'Review failed');
              return of(null);
            }),
            finalize(() => this.loading.set(false)),
          );
        }),
      )
      .subscribe((res) => {
        if (!res) {
          return;
        }
        this.result.set(res);
        const fieldsRecord = this.fieldsAsRecord(res.fields);
        const merged = this.mergeFields(fieldsRecord, res.isReviewed ? res.reviewedFieldsJson : null);
        const currency = merged['currency'];
        this.invoiceCurrency.set(
          typeof currency === 'string' && currency.trim() ? currency.trim().toUpperCase() : null,
        );
        this.ensureDynamicControls(merged);
        this.form.patchValue(this.toPatchValue(merged), { emitEvent: false });
        for (const key of this.dynamicFieldKeys()) {
          const raw = merged[key];
          const str =
            raw === null || raw === undefined
              ? ''
              : typeof raw === 'number'
                ? String(raw)
                : String(raw);
          this.form.get(key)?.setValue(str, { emitEvent: false });
        }
        this.form.updateValueAndValidity({ emitEvent: false });
        const snapshot = { ...(this.form.getRawValue() as Record<string, string>) };
        this.originalMergedSnapshot.set(snapshot);
        this.refreshChangeTracking();
        this.form.markAsPristine();
        this.form.markAsUntouched();
      });
  }

  protected onSubmit(): void {
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      return;
    }
    const id = this.invoiceId();
    if (!id) {
      return;
    }
    this.isSubmitting.set(true);
    try {
      const raw = this.form.getRawValue() as InvoiceReviewFormValue;

      const apiPayload: ReviewInvoicePayload = {
        invoiceNumber: raw.invoiceNumber.trim(),
        vendorName: raw.vendorName.trim(),
        invoiceDate: raw.invoiceDate,
        dueDate: raw.dueDate,
        subtotal: Number(raw.subtotal || 0),
        taxAmount: Number(raw.taxAmount || 0),
        totalAmount: Number(raw.totalAmount || 0),
        currency: raw.currency.trim().toUpperCase(),
        reviewedBy: 1, // replace with logged-in user id if you have one
      };

      const payload = buildPreparedReviewPayload(id, raw, this.originalMergedSnapshot());
      this.lastPreparedPayload.set(payload);

      this.isSubmitting.set(true);

      this.invoiceApi
        .reviewInvoice(id, apiPayload)
        .pipe(
          catchError((err: unknown) => {
            const message = this.errorHandling.getErrorMessage(err, {
              defaultMessage: 'Failed to save invoice review.',
            });
            this.loadError.set(message);
            this.toastr.error(message, 'Review failed');
            return of(null);
          }),
          finalize(() => this.isSubmitting.set(false)),
        )
        .subscribe({
          next: (res) => {
            this.loadError.set(null);
            // optionally refresh the invoice result here
            if (res === null) {
              return;
            }

            void this.router.navigate(['/history'], {
              queryParams: {
                reviewStatus: 'success',
                reviewMessage: 'Invoice review saved successfully.',
              },
            });
          },
          error: (err: unknown) => {
            const message = this.errorHandling.getErrorMessage(err, {
              defaultMessage: 'Failed to save invoice review.',
            });
            this.loadError.set(message);
            this.toastr.error(message, 'Review failed');
          },
        });
    } finally {
      this.isSubmitting.set(false);
    }
  }

  protected fieldLabel(field: string): string {
    const labels: Record<string, string> = {
      invoiceNumber: 'Invoice Number',
      vendorName: 'Vendor Name',
      invoiceDate: 'Invoice Date',
      dueDate: 'Due Date',
      subtotal: 'Subtotal',
      taxAmount: 'Tax Amount',
      totalAmount: 'Total Amount',
      currency: 'Currency',
    };
    return labels[field] ?? field;
  }

  protected confidenceFor(field: string): number | null {
    const confidence = this.result()?.confidence;
    if (!confidence) {
      return null;
    }
    const raw = confidence[field];
    if (raw === undefined || raw === null || raw === '') {
      return null;
    }
    const n = Number(raw);
    if (Number.isNaN(n)) {
      return null;
    }
    if (n > 0 && n <= 1) {
      return Math.round(n * 100);
    }
    return Math.round(n);
  }

  protected showBaseFieldError(key: BaseFieldKey): boolean {
    const c = this.form.get(key);
    if (!c) {
      return false;
    }
    return c.invalid && (c.dirty || c.touched);
  }

  protected baseFieldErrorMessage(key: BaseFieldKey): string {
    const c = this.form.get(key);
    if (!c?.errors) {
      return '';
    }
    const e = c.errors;
    if (e['required']) {
      return 'This field is required.';
    }
    if (e['numeric']) {
      return 'Enter a valid number.';
    }
    if (e['min']) {
      return 'Must be zero or greater.';
    }
    if (e['currencyFormat']) {
      return 'Use a 3-letter currency code (e.g. USD).';
    }
    return 'Invalid value.';
  }

  protected showDueBeforeInvoiceError(): boolean {
    if (!this.form.hasError('dueBeforeInvoice')) {
      return false;
    }
    const due = this.form.get('dueDate');
    const inv = this.form.get('invoiceDate');
    return Boolean(due?.touched || inv?.touched || this.form.touched);
  }

  protected baseInputClasses(key: BaseFieldKey): string {
    const base =
      'mt-1 w-full rounded-md border px-3 py-2 text-slate-900 shadow-sm dark:bg-slate-950 dark:text-white';
    const crossDate =
      this.showDueBeforeInvoiceError() && (key === 'dueDate' || key === 'invoiceDate');
    const invalid = this.showBaseFieldError(key) || crossDate;
    return invalid
      ? `${base} border-red-500 focus:border-red-500 focus:ring-red-500 dark:border-red-500`
      : `${base} border-slate-300 dark:border-slate-600`;
  }

  private refreshChangeTracking(): void {
    const orig = this.originalMergedSnapshot();
    if (!orig) {
      this.changedFieldsMap.set({});
      this.changedFieldCount.set(0);
      return;
    }
    const cur = this.form.getRawValue() as Record<string, string>;
    const ch = computeChangedFields(orig, cur);
    this.changedFieldsMap.set(ch);
    this.changedFieldCount.set(Object.keys(ch).length);
  }

  private resetFormState(): void {
    const forRemoval = this.form as unknown as FormGroup;
    for (const key of this.dynamicFieldKeys()) {
      if (forRemoval.contains(key)) {
        forRemoval.removeControl(key);
      }
    }
    this.dynamicFieldKeys.set([]);
    this.originalMergedSnapshot.set(null);
    this.lastPreparedPayload.set(null);
    this.changedFieldsMap.set({});
    this.changedFieldCount.set(0);
    this.form.reset(
      {
        invoiceNumber: '',
        vendorName: '',
        invoiceDate: '',
        dueDate: '',
        subtotal: '',
        taxAmount: '',
        totalAmount: '',
        currency: '',
      },
      { emitEvent: false },
    );
  }

  private fieldsAsRecord(fields: InvoiceResultResponse['fields']): Record<string, unknown> {
    if (fields && typeof fields === 'object' && !Array.isArray(fields)) {
      return fields as Record<string, unknown>;
    }
    return {};
  }

  private mergeFields(
    extractedFields: Record<string, unknown>,
    reviewedFieldsJson: InvoiceResultResponse['reviewedFieldsJson'],
  ): Record<string, unknown> {
    const reviewed = this.parseReviewedFields(reviewedFieldsJson);
    return { ...extractedFields, ...reviewed };
  }

  private parseReviewedFields(
    reviewedFieldsJson: InvoiceResultResponse['reviewedFieldsJson'],
  ): Record<string, unknown> {
    if (!reviewedFieldsJson) {
      return {};
    }
    if (typeof reviewedFieldsJson === 'object' && !Array.isArray(reviewedFieldsJson)) {
      return reviewedFieldsJson as Record<string, unknown>;
    }
    if (typeof reviewedFieldsJson === 'string') {
      try {
        const parsed: unknown = JSON.parse(reviewedFieldsJson);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          return parsed as Record<string, unknown>;
        }
      } catch {
        return {};
      }
    }
    return {};
  }

  private ensureDynamicControls(merged: Record<string, unknown>): void {
    const dynamicKeys = Object.keys(merged).filter(
      (key) => !BASE_FIELDS.includes(key as BaseFieldKey),
    );
    this.dynamicFieldKeys.set(dynamicKeys);
    const dynamicForm = this.form as unknown as FormGroup<Record<string, FormControl<string>>>;
    for (const key of dynamicKeys) {
      if (!dynamicForm.contains(key)) {
        dynamicForm.addControl(key, this.fb.control(''));
      }
    }
  }

  private toPatchValue(merged: Record<string, unknown>): Record<BaseFieldKey, string> {
    return {
      invoiceNumber: merged['invoiceNumber'] == null ? '' : String(merged['invoiceNumber']),
      vendorName: merged['vendorName'] == null ? '' : String(merged['vendorName']),
      invoiceDate: normalizeDateForDateInput(merged['invoiceDate']),
      dueDate: normalizeDateForDateInput(merged['dueDate']),
      subtotal: normalizeAmountForInput(merged['subtotal']),
      taxAmount: normalizeAmountForInput(merged['taxAmount']),
      totalAmount: normalizeAmountForInput(merged['totalAmount']),
      currency:
        merged['currency'] == null || merged['currency'] === ''
          ? ''
          : String(merged['currency']).trim().toUpperCase(),
    };
  }

  private errorMessage(err: unknown): string {
    if (err instanceof HttpErrorResponse && err.status === 404 && err.error?.detail === 'Invoice not found.') {
      return 'Invoice not found.';
    }
    return this.errorHandling.getErrorMessage(err, {
      defaultMessage: 'Failed to load invoice result.',
      notFoundMessage:
        'No extraction result was found for this invoice. It may not be processed yet—use Process on the History page, then open Review again.',
    });
  }
}
