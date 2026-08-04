import { DatePipe } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import {
  catchError,
  debounceTime,
  distinctUntilChanged,
  finalize,
  of,
  Subject,
  switchMap,
  tap,
} from 'rxjs';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { InvoiceApiService, InvoiceListItem, InvoiceListResponse } from '../../../services/invoice-api.service';
import { InvoiceListRefreshService } from '../../../services/invoice-list-refresh.service';

@Component({
  selector: 'app-invoice-history-page',
  standalone: true,
  imports: [FormsModule, DatePipe],
  templateUrl: './invoice-history-page.component.html',
  styleUrl: './invoice-history-page.component.css',
})
export class InvoiceHistoryPageComponent {
  private readonly invoiceApi = inject(InvoiceApiService);
  private readonly listRefresh = inject(InvoiceListRefreshService);
  private readonly router = inject(Router);
  private readonly route = inject(ActivatedRoute);
  private readonly search$ = new Subject<string>();

  protected readonly rows = signal<InvoiceListItem[]>([]);
  protected readonly query = signal('');
  protected readonly from = signal('');
  protected readonly to = signal('');
  protected readonly loading = signal(true);
  protected readonly loadError = signal<string | null>(null);
  protected readonly processingId = signal<string | null>(null);
  protected readonly actionBanner = signal<{ type: 'success' | 'error'; text: string } | null>(null);
  protected readonly page = signal(1);
  protected readonly limit = signal(10);
  protected readonly totalItems = signal(0);
  protected readonly totalPages = signal(1);

  constructor() {
    this.search$
      .pipe(
        debounceTime(200),
        distinctUntilChanged(),
        switchMap((q) => this.fetchList(q)),
        takeUntilDestroyed(),
      )
      .subscribe((response) => this.applyListResponse(response));

    this.listRefresh.onRefresh$.pipe(takeUntilDestroyed()).subscribe(() => {
      this.fetchList(this.query()).subscribe((response) => this.applyListResponse(response));
    });

    this.route.queryParamMap.pipe(takeUntilDestroyed()).subscribe((params) => {
      const status = params.get('reviewStatus');
      const message = params.get('reviewMessage');

      if (status === 'success' && message) {
        this.actionBanner.set({ type: 'success', text: message });
      } else if (status === 'error' && message) {
        this.actionBanner.set({ type: 'error', text: message });
      } else {
        this.actionBanner.set(null);
      }
    });

    this.fetchList(this.query()).subscribe((response) => this.applyListResponse(response));
  }

  protected onQueryInput(value: string): void {
    this.query.set(value);
    this.page.set(1);
    this.search$.next(value);
  }

  protected applyFilters(): void {
    this.page.set(1);
    this.fetchList(this.query()).subscribe((response) => this.applyListResponse(response));
  }

  protected onPageChange(nextPage: number): void {
    if (nextPage < 1 || nextPage > this.totalPages()) {
      return;
    }
    this.page.set(nextPage);
    this.fetchList(this.query()).subscribe((response) => this.applyListResponse(response));
  }

  protected onLimitChange(value: string): void {
    this.limit.set(Number(value));
    this.page.set(1);
    this.fetchList(this.query()).subscribe((response) => this.applyListResponse(response));
  }

  protected uploadedAtDisplay(value: string): string | null {
    if (!value || value === '—') {
      return null;
    }
    return value;
  }

  protected rowHasValidId(row: InvoiceListItem): boolean {
    return row.id !== '' && row.id !== '—';
  }

  protected canShowProcess(row: InvoiceListItem): boolean {
    if (!this.rowHasValidId(row)) {
      return false;
    }
    const s = this.normalizeProcessingStatus(row.processingStatus);
    return s !== 'processed' && s !== 'reviewed';
  }

  protected canShowReview(row: InvoiceListItem): boolean {
    if (!this.rowHasValidId(row)) {
      return false;
    }
    const s = this.normalizeProcessingStatus(row.processingStatus);
    return s === 'processed' || s === 'reviewed';
  }

  protected isRowProcessing(row: InvoiceListItem): boolean {
    return this.processingId() === row.id;
  }

  protected onProcess(row: InvoiceListItem): void {
    if (!this.rowHasValidId(row) || this.processingId()) {
      return;
    }
    this.actionBanner.set(null);
    this.processingId.set(row.id);
    this.invoiceApi
      .processInvoice(row.id)
      .pipe(
        catchError((err: unknown) => {
          this.actionBanner.set({ type: 'error', text: this.processErrorMessage(err) });
          return of(null);
        }),
        finalize(() => this.processingId.set(null)),
      )
      .subscribe((ok) => {
        if (ok !== null) {
          this.actionBanner.set({
            type: 'success',
            text: 'Invoice processing was started successfully.',
          });
          this.fetchList(this.query()).subscribe((response) => this.applyListResponse(response));
        }
      });
  }

  protected onReview(row: InvoiceListItem): void {
    if (!this.rowHasValidId(row)) {
      return;
    }
    void this.router.navigate(['/review', row.id]);
  }

  private normalizeProcessingStatus(status: string): string {
    return status
      .trim()
      .toLowerCase()
      .replace(/[\s-]+/g, '_');
  }

  private processErrorMessage(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      if (err.status === 0) {
        return 'Cannot reach the server. Check that the API is running.';
      }
      if (typeof err.error === 'string' && err.error) {
        return err.error;
      }
      if (err.error && typeof err.error === 'object' && 'message' in err.error) {
        const m = (err.error as { message: unknown }).message;
        if (typeof m === 'string' && m) {
          return m;
        }
      }
      return `Failed to process invoice (${err.status}).`;
    }
    return 'Failed to process invoice.';
  }

  private fetchList(q: string) {
    this.loading.set(true);
    this.loadError.set(null);
    return this.invoiceApi
      .getInvoices({
        q: q || undefined,
        from: this.from() || undefined,
        to: this.to() || undefined,
        page: this.page(),
        limit: this.limit(),
      })
      .pipe(
        tap((response) => this.applyListResponse(response)),
        catchError((err: unknown) => {
          this.loadError.set(this.errorMessage(err));
          return of({
            items: [] as InvoiceListItem[],
            page: 1,
            limit: this.limit(),
            total: 0,
            totalPages: 1,
          } as InvoiceListResponse);
        }),
        finalize(() => this.loading.set(false)),
      );
  }

  private applyListResponse(response: InvoiceListResponse): void {
    this.rows.set(response.items);
    this.page.set(response.page);
    this.limit.set(response.limit);
    this.totalItems.set(response.total);
    this.totalPages.set(response.totalPages);
  }

  private errorMessage(err: unknown): string {
    if (err instanceof HttpErrorResponse) {
      if (err.status === 0) {
        return 'Cannot reach the server. Check that the API is running at your configured base URL.';
      }
      if (typeof err.error === 'string' && err.error) {
        return err.error;
      }
      if (err.error && typeof err.error === 'object' && 'message' in err.error) {
        const m = (err.error as { message: unknown }).message;
        if (typeof m === 'string' && m) {
          return m;
        }
      }
      return `Failed to load invoices (${err.status}).`;
    }
    return 'Failed to load invoices.';
  }
}
