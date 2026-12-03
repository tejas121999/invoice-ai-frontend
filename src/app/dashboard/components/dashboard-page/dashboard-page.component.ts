import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { catchError, finalize, map, of } from 'rxjs';
import { InvoiceApiService, InvoiceSummaryResponse } from '../../../services/invoice-api.service';
import {
  DuplicateCheckModelResult,
  DuplicateCheckPair,
  DuplicateCheckResponse,
  PaymentApiService,
} from '../../../services/payment-api.service';

interface DashboardWidget {
  title: string;
  value: string;
  hint: string;
}

@Component({
  selector: 'app-dashboard-page',
  standalone: true,
  imports: [DatePipe],
  templateUrl: './dashboard-page.component.html',
  styleUrl: './dashboard-page.component.css',
})
export class DashboardPageComponent implements OnInit {
  private readonly invoiceApi = inject(InvoiceApiService);
  private readonly paymentApi = inject(PaymentApiService);
  private readonly destroyRef = inject(DestroyRef);

  protected readonly widgets = signal<DashboardWidget[]>([
    { title: 'Total invoices', value: '—', hint: 'Loading…' },
    { title: 'Uploaded', value: '—', hint: 'Loading…' },
    { title: 'Processing', value: '—', hint: 'Loading…' },
  ]);

  protected readonly loading = signal(true);
  protected readonly loadError = signal<string | null>(null);
  protected readonly duplicateCheck = signal<DuplicateCheckResponse | null>(null);
  protected readonly duplicateCheckLoading = signal(false);
  protected readonly duplicateCheckError = signal<string | null>(null);

  ngOnInit(): void {
    this.loadSummary();
  }

  protected runDuplicateCheck(): void {
    if (this.duplicateCheckLoading()) return;
    this.duplicateCheck.set(null);
    this.duplicateCheckError.set(null);
    this.duplicateCheckLoading.set(true);
    this.paymentApi.runDuplicateCheck().pipe(
      takeUntilDestroyed(this.destroyRef),
      finalize(() => this.duplicateCheckLoading.set(false)),
    ).subscribe({
      next: (result) => this.duplicateCheck.set(result),
      error: (error: unknown) => this.duplicateCheckError.set(this.duplicateCheckErrorMessage(error)),
    });
  }

  protected duplicateProbability(model: DuplicateCheckModelResult): number | null {
    for (const [className, probability] of Object.entries(model.class_probability_estimates)) {
      if (['1', 'duplicate'].includes(className.trim().toLowerCase())) return probability;
    }
    return null;
  }

  protected formatProbability(probability: number | null): string {
    return probability === null
      ? 'Not available'
      : new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 }).format(probability);
  }

  protected missingFeatureEntries(pair: DuplicateCheckPair): Array<{ name: string; inputs: string[] }> {
    return Object.entries(pair.missing_feature_inputs).map(([name, inputs]) => ({ name, inputs }));
  }

  private loadSummary(): void {
    this.loading.set(true);
    this.loadError.set(null);

    this.invoiceApi
      .getInvoiceSummary()
      .pipe(
        map((summary) => this.buildWidgets(summary)),
        catchError((err: unknown) => {
          this.loadError.set(this.errorMessage(err));
          return of([
            { title: 'Total invoices', value: '—', hint: 'Unable to load' },
            { title: 'Uploaded', value: '—', hint: 'Unable to load' },
            { title: 'Processing', value: '—', hint: 'Unable to load' },
          ]);
        }),
        finalize(() => this.loading.set(false)),
      )
      .subscribe((items) => this.widgets.set(items));
  }

  private buildWidgets(summary: InvoiceSummaryResponse): DashboardWidget[] {
    return [
      {
        title: 'Total invoices',
        value: String(summary.totalInvoices),
        hint: `${summary.uploaded} uploaded`,
      },
      {
        title: 'Processing',
        value: String(summary.processing),
        hint: `${summary.processed} processed • ${summary.reviewed} reviewed`,
      },
      {
        title: 'Failed',
        value: String(summary.failed),
        hint: `${summary.reviewed} reviewed`,
      },
    ];
  }

  private errorMessage(err: unknown): string {
    if (err instanceof Error) {
      return err.message;
    }
    return 'Unable to load dashboard metrics.';
  }

  private duplicateCheckErrorMessage(error: unknown): string {
    if (error instanceof HttpErrorResponse && error.status === 401) {
      return 'Your session has expired. Please sign in again.';
    }
    const detail = error instanceof HttpErrorResponse && this.isRecord(error.error)
      ? error.error['detail'] : null;
    if (this.isRecord(detail)) {
      switch (detail['code']) {
        case 'DUPLICATE_CHECK_LIMIT_EXCEEDED':
          return 'This duplicate check is too large to run at once. Reduce the eligible payment set or try again later.';
        case 'DUPLICATE_CHECK_CANDIDATE_SCAN_LIMIT_EXCEEDED':
          return 'The candidate list is too large to scan safely. Narrowing the dataset is required before checking.';
        case 'DUPLICATE_CHECK_INCONSISTENT_ALLOCATIONS':
          return 'A payment has inconsistent allocation records. Resolve the allocation data before running this check.';
      }
    }
    if (error instanceof HttpErrorResponse && error.status >= 500) {
      return 'The duplicate check could not be completed because of a server or model error. Please try again later.';
    }
    if (error instanceof Error && error.message) return error.message;
    return 'The duplicate check could not be completed. Please try again.';
  }

  private isRecord(value: unknown): value is Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
  }
}
